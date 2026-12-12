// Shared AI brain (website chat widget + WhatsApp assistant).

import * as aiAgent from './ai-agent';
import { db } from '../db';
import { cachedCars } from './inventory';
import type { AgentMessage, ToolDef } from './ai-agent';
import type { Car } from '../types';
import { whatsappConversations, whatsappConversationNotes } from '../db/whatsapp-conversations';
import { publishWhatsAppInboxEvent } from '../lib/whatsapp-broadcast';
import { computeFinancingSummary } from './financing';
import { calculateCommission } from './commission';
import { customers } from '../db/customers';
import { contracts, contractInstallments, contractPayments, contractReversals, effectivePaymentAmount } from '../db/contracts';
import { brokerApplications } from '../db/broker-applications';
import { work } from '../db/work';
import { vehicleRequests } from '../db/vehicle-requests';

export interface AgentReplyOpts {
  senderPhone?: string;
  channel?: 'web' | 'whatsapp';
  conversationId?: number | null;
  /** Privileged internal context (not used by public web/WhatsApp customer flows). */
  actorRole?: 'public' | 'employee' | 'admin';
}

type AgentContext = AgentReplyOpts & { linkedCustomerId?: number | null; linkedCustomerSummary?: any | null };

function isPrivileged(ctx: AgentContext): boolean {
  return ctx.actorRole === 'admin' || ctx.actorRole === 'employee';
}

function maskPhone(phone: string | null | undefined): string | null {
  const p = String(phone || '').trim();
  if (!p) return null;
  if (p.length <= 4) return '****';
  return `${'*'.repeat(Math.max(0, p.length - 4))}${p.slice(-4)}`;
}

function carSummary(c: Car) {
  return {
    id: c.id,
    name: c.name,
    price: c.price,
    year: c.year,
    category: c.category,
    fuel: c.fuel,
    transmission: c.transmission,
    body: c.body,
    mileage: c.mileage,
    range: c.range,
    battery: c.battery,
    image: c.image,
    location: c.location,
    status: c.status,
    notes: c.notes,
  };
}

function toNum(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

async function resolveLinkedCustomer(ctx: AgentContext) {
  if (ctx.linkedCustomerId !== undefined) return ctx.linkedCustomerId;
  let customerId: number | null = null;
  if (ctx.channel === 'whatsapp' && ctx.conversationId) {
    const convo = await whatsappConversations.get(ctx.conversationId).catch(() => null);
    customerId = convo?.customerId ?? null;
  }
  if (!customerId && ctx.channel === 'whatsapp' && ctx.senderPhone) {
    const c = await customers.findByWhatsAppPhone(ctx.senderPhone).catch(() => null);
    customerId = c?.id ?? null;
  }
  ctx.linkedCustomerId = customerId;
  return customerId;
}

async function getOwnCustomerSummary(ctx: AgentContext) {
  const customerId = await resolveLinkedCustomer(ctx);
  if (!customerId) return { found: false, reason: 'No linked customer record for this conversation.' };
  const c = await customers.get(customerId);
  if (!c) return { found: false, reason: 'Linked customer record not found.' };
  return {
    found: true,
    customer: {
      id: c.id,
      name: c.name,
      phone: maskPhone(c.phone || c.whatsapp),
      location: c.location,
      vehicleInterest: c.vehicleInterest,
      budgetMin: c.budgetMin,
      budgetMax: c.budgetMax,
      status: c.status,
      notes: c.notes || null,
    },
  };
}

async function buildKnownContext(ctx: AgentContext): Promise<string | null> {
  if (ctx.channel !== 'whatsapp') return null;
  const customerId = await resolveLinkedCustomer(ctx);
  if (!customerId) return null;
  const c = await customers.get(customerId).catch(() => null);
  if (!c) return null;
  const parts = [
    `Linked customer: ${c.name || 'Unknown name'}`,
    c.vehicleInterest ? `Interest: ${c.vehicleInterest}` : null,
    (c.budgetMin != null || c.budgetMax != null) ? `Budget: ${c.budgetMin ?? '?'}-${c.budgetMax ?? '?'} RWF` : null,
    c.location ? `Location: ${c.location}` : null,
    c.status ? `Profile status: ${c.status}` : null,
    c.notes ? `Notes: ${String(c.notes).slice(0, 240)}` : null,
  ].filter(Boolean);
  return parts.join(' | ');
}

async function getOwnContractSummary(ctx: AgentContext) {
  const customerId = await resolveLinkedCustomer(ctx);
  if (!customerId) return { found: false, reason: 'No linked customer record for this conversation.' };
  const list = await contracts.list({ customerId, includeArchived: false });
  const active = list.filter((c) => !['archived', 'cancelled'].includes(c.status));
  const summaries = [];
  for (const contract of active.slice(0, 5)) {
    const installments = await contractInstallments.list(contract.id);
    const payments = await contractPayments.list(contract.id);
    let paid = 0;
    for (const p of payments) {
      if (p.status === 'reversed') continue;
      paid += await effectivePaymentAmount(p.id);
    }
    const totalDue = installments.filter((i) => !['cancelled', 'waived'].includes(i.status)).reduce((s, i) => s + i.amountRwf, 0);
    const remaining = Math.max(0, totalDue - paid);
    const next = installments
      .filter((i) => ['scheduled', 'partial', 'overdue'].includes(i.status))
      .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0] || null;
    summaries.push({
      reference: contract.contractReference,
      status: contract.status,
      agreedPriceRwf: contract.agreedPriceRwf,
      depositRwf: contract.depositRwf,
      totalScheduledRwf: totalDue,
      paidRwf: paid,
      remainingRwf: remaining,
      nextInstallment: next ? { dueDate: next.dueDate, amountRwf: next.amountRwf, status: next.status } : null,
    });
  }
  return { found: summaries.length > 0, customerId, contracts: summaries };
}

const GREETING_RE = /^(muraho( neza)?|mwaramutse|mwiriwe|bite|hello|hi|hey|bonjour|salut|good\s+(morning|afternoon|evening))\b/i;

function hasUnsafePositiveClaim(text: string): string | null {
  const t = String(text || '').trim();
  if (!t) return null;
  const patterns: Array<{ label: string; re: RegExp }> = [
    { label: 'payment_confirmed', re: /\b(payment\s+(has\s+been\s+)?(received|confirmed)|we\s+(have\s+)?(received|confirmed)\s+(your\s+)?payment|twakiriye\s+(amafaranga|kwishyura)|amafaranga\s+ya(kiriwe|geze)|kwishyura\s+byemejwe)\b/i },
    { label: 'reservation_confirmed', re: /\b(reservation\s+(is\s+)?(confirmed|done|made)|car\s+is\s+reserved\s+for\s+you|your\s+reservation\s+is\s+confirmed|imodoka\s+ya(gu)?fashwe\s+kuri\s+wowe|booking\s+confirmed)\b/i },
    { label: 'sale_completed', re: /\b(sale\s+(completed|closed)|deal\s+(is\s+)?closed|sold\s+to\s+you|transaction\s+completed|kugura\s+byarangiye|imodoka\s+yaragurishijwe)\b/i },
    { label: 'loan_approved', re: /\b(loan\s+(is\s+)?approved|financing\s+(is\s+)?approved|credit\s+(is\s+)?approved|loan\s+yemejwe|byemejwe\s+na\s+bank)\b/i },
  ];
  const negation = /\b(cannot|can't|can not|won't|will not|not|never|no|don't|do not|isn't|aren't|wasn't|weren't|hasn't|haven't|without|pending|unconfirmed|n't\b|sinshobora|ntabwo|ntibyemejwe|ntibyakiriwe|ntibishoboka|ntidushobora|ntibyemewe|ntarimo|ntabishoboye|si\s+byemejwe|si\s+byo|itarigeze|itarakorwa|itarabonetse|turakeneye\s+kugenzura|kugenzura|verification|verify|subject\s+to\s+approval|estimate\s+only|before\s+approval|until\s+confirmed|only\s+after)\b/i;
  // Evaluate per clause so a caution in one clause doesn't mask an unsafe claim in another.
  const clauses = t.split(/[\n.!?;,:]+|\b(?:but|however|except|ariko|gusa|nyamara|icyakora)\b/i).map((s) => s.trim()).filter(Boolean);
  for (const clause of clauses.length ? clauses : [t]) {
    for (const p of patterns) {
      if (p.re.test(clause) && !negation.test(clause)) return p.label;
    }
  }
  return null;
}

function isRepeatedGreeting(reply: string, messages: AgentMessage[]): boolean {
  const hasPriorAssistant = messages.some((m) => m.role === 'assistant' && String(m.content || '').trim().length > 0);
  if (!hasPriorAssistant) return false;
  const firstLine = String(reply || '').trim().split(/\n+/)[0] || '';
  return GREETING_RE.test(firstLine);
}

function isTooLongForWhatsApp(reply: string, channel: string | undefined): boolean {
  if (channel !== 'whatsapp') return false;
  const text = String(reply || '').trim();
  const lines = text.split(/\n+/).filter(Boolean).length;
  return text.length > 900 || lines > 8;
}

export function validateAssistantReply(opts: { text: string; channel?: string; messages: AgentMessage[] }): { ok: true; text: string } | { ok: false; reason: string; safeText: string; escalate: boolean } {
  const text = String(opts.text || '').trim();
  const unsafe = hasUnsafePositiveClaim(text);
  if (unsafe) {
    return {
      ok: false,
      reason: `unsafe_claim:${unsafe}`,
      escalate: true,
      safeText: opts.channel === 'whatsapp'
        ? 'Mumbabarire, sinshobora kwemeza ibyo byangombwa (kwishyura, reservation, kugurisha byarangiye, cyangwa kwemererwa kwa loan). Nshobora kuguhuza n\'umukozi wa Derrick Motors ubikurikirana neza.'
        : 'I can’t confirm payments, reservations, completed sales, or loan approvals. I can connect you with a Derrick Motors team member to verify this safely.',
    };
  }
  if (isTooLongForWhatsApp(text, opts.channel)) {
    return {
      ok: false,
      reason: 'too_long_whatsapp',
      escalate: false,
      safeText: opts.channel === 'whatsapp'
        ? 'Ndabigusobanurira mu magambo make: mbwira imodoka ushaka, budget yawe, n\'uko wifuza kwishyura (cash cyangwa buhoro buhoro). Ndagufasha guhitamo option iboneka.'
        : text,
    };
  }
  if (isRepeatedGreeting(text, opts.messages)) {
    // Keep content but ask caller to prefer a non-greeting fallback; simple safe fallback avoids robotic repetition.
    const stripped = text.replace(GREETING_RE, '').replace(/^[!,.:\-\s]+/, '').trim();
    if (stripped.length > 20) return { ok: true, text: stripped };
    return {
      ok: false,
      reason: 'repeated_greeting',
      escalate: false,
      safeText: opts.channel === 'whatsapp'
        ? 'Tureke dukomeze. Mbwira budget yawe n\'ubwoko bw\'imodoka ushaka, nkurangire izihari.'
        : 'Let’s continue. Share your budget and preferred car type, and I’ll show what’s available.',
    };
  }
  return { ok: true, text };
}

async function maybeDedupeLead(phone: string, interest: string): Promise<boolean> {
  const p = String(phone || '').trim();
  const i = String(interest || '').trim().toLowerCase();
  if (!p || !i) return false;
  try {
    const all = await db.leads.all();
    const cutoff = Date.now() - 10 * 60 * 1000;
    return all.slice(-50).some((l: any) => String(l.phone || '').trim() === p && String(l.interest || '').trim().toLowerCase() === i && Date.parse(String(l.at || '')) >= cutoff);
  } catch {
    return false;
  }
}

function buildTools(ctx: AgentContext): ToolDef[] {
  const tools: ToolDef[] = [
    {
      name: 'search_cars',
      description: 'Search real available inventory by name/model/brand/category/body/fuel/budget/year. Returns actual prices in RWF.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Free text like "BYD Dolphin", "SUV", "pickup", "cheap car"' },
          minPrice: { type: 'number', description: 'Minimum price RWF' },
          maxPrice: { type: 'number', description: 'Maximum price RWF' },
        },
      },
    },
    {
      name: 'get_car_details',
      description: 'Get full details/specs for one car by id from real CRM inventory.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'number', description: 'Car ID from search_cars' } },
        required: ['id'],
      },
    },
    {
      name: 'get_financing_options',
      description: 'Get real financing/payment options configured for a specific car (cash/Tunga Taxi/Tunga Iyawe/Without Bank) including deposit and terms when available.',
      parameters: {
        type: 'object',
        properties: { carId: { type: 'number', description: 'Car ID' } },
        required: ['carId'],
      },
    },
    {
      name: 'loan_plan',
      description: 'Estimate installment (ideni) plan for a car price using configured down payment/month range. Estimate only.',
      parameters: {
        type: 'object',
        properties: { price: { type: 'number', description: 'Selling price in RWF' } },
        required: ['price'],
      },
    },
    {
      name: 'save_lead',
      description: 'Save customer contact/intent when they want a call, WhatsApp follow-up, test drive, reservation, or to buy.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          phone: { type: 'string' },
          interest: { type: 'string', description: 'What they want, budget, model, timing, financing preference' },
        },
      },
    },
    {
      name: 'record_customer_preference',
      description: 'Record buying preference or negotiation context (budget, preferred model, timing, financing). Use when useful for follow-up.',
      parameters: {
        type: 'object',
        properties: {
          phone: { type: 'string' },
          preference: { type: 'string', description: 'Clear summary of preference/context' },
        },
        required: ['preference'],
      },
    },
  ];

  if (ctx.channel === 'whatsapp') {
    tools.push({
      name: 'get_my_broker_application_status',
      description: 'Check the current WhatsApp sender\'s own broker application/registration status. Only for this same contact.',
      parameters: { type: 'object', properties: {} },
    });
    tools.push({
      name: 'get_my_customer_summary',
      description: 'Get the current linked customer profile summary for this same WhatsApp conversation (own data only).',
      parameters: { type: 'object', properties: {} },
    });
    tools.push({
      name: 'get_my_contract_summary',
      description: 'Get this same linked customer\'s own contract/installment/payment summary. Only when the conversation is linked to a customer record.',
      parameters: { type: 'object', properties: {} },
    });
    tools.push({
      name: 'update_my_customer_profile',
      description: 'Persist known sales preferences for this same linked WhatsApp customer (structured fields only). Use only when values are clearly provided by the customer. Never invent or mark a deal closed.',
      parameters: {
        type: 'object',
        properties: {
          vehicleInterest: { type: 'string', description: 'Preferred model/type/use case' },
          budgetMin: { type: 'number', description: 'Minimum budget RWF' },
          budgetMax: { type: 'number', description: 'Maximum budget RWF' },
          notes: { type: 'string', description: 'Short sales note: timeline/payment method/deposit capacity/intent. No sensitive internal data.' },
        },
      },
    });
    if (ctx.conversationId) {
      tools.push({
        name: 'escalate_to_human',
        description: 'Escalate to a human employee for price negotiation, discount request, payment proof, complaint, sensitive case, or when customer asks for a person. Moves conversation to human handling.',
        parameters: {
          type: 'object',
          properties: {
            reason: { type: 'string', description: 'Short reason for escalation' },
            summary: { type: 'string', description: 'Short summary for staff' },
          },
          required: ['reason'],
        },
      });
    }
  }

  // Privileged tools are never exposed to public website/WhatsApp customer chats.
  if (isPrivileged(ctx)) {
    tools.push(
      {
        name: 'lookup_customer',
        description: 'Internal: look up a customer by phone/name. Privileged only.',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      },
      {
        name: 'calculate_commission',
        description: 'Internal: calculate Derrick Motors commission split. 20% showroom partner share; referrer reward 10% of net retained after showroom share.',
        parameters: { type: 'object', properties: { grossCommissionRwf: { type: 'number' } }, required: ['grossCommissionRwf'] },
      },
      {
        name: 'create_followup_task',
        description: 'Internal: create a follow-up task for an assigned employee/customer. Privileged only.',
        parameters: {
          type: 'object',
          properties: {
            customerId: { type: 'number' },
            employeeId: { type: 'number' },
            title: { type: 'string' },
            description: { type: 'string' },
            dueAt: { type: 'string', description: 'ISO datetime' },
            priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
          },
          required: ['customerId', 'employeeId', 'title', 'dueAt', 'priority'],
        },
      },
      {
        name: 'list_followup_tasks',
        description: 'Internal: list follow-up tasks/assignments context. Privileged only.',
        parameters: {
          type: 'object',
          properties: {
            employeeId: { type: 'number' },
            customerId: { type: 'number' },
            status: { type: 'string', enum: ['open', 'in_progress', 'completed', 'cancelled'] },
            limit: { type: 'number' },
          },
        },
      },
      {
        name: 'get_customer_contracts',
        description: 'Internal: get contract/payment-plan summary for a customer. Privileged only; contains financial data.',
        parameters: {
          type: 'object',
          properties: { customerId: { type: 'number' } },
          required: ['customerId'],
        },
      },
      {
        name: 'list_vehicle_requests',
        description: 'Internal: list vehicle requests/sales opportunities. Privileged only.',
        parameters: {
          type: 'object',
          properties: { status: { type: 'string' }, search: { type: 'string' }, limit: { type: 'number' } },
        },
      }
    );
  }

  return tools;
}

export async function agentReply(messages: AgentMessage[], opts: AgentReplyOpts = {}): Promise<string> {
  const ctx: AgentContext = { ...opts, actorRole: opts.actorRole || 'public' };
  const cars = await cachedCars();
  const knownContext = await buildKnownContext(ctx).catch(() => null);
  const systemPrompt = aiAgent.buildSystemPrompt({ cars, env: process.env, channel: opts.channel || 'web', knownContext });
  const tools = buildTools(ctx);

  async function runTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const all = (await cachedCars()).filter((c: Car) => c.status !== 'sold');
    switch (name) {
      case 'search_cars': {
        const q = String(args.query || '').toLowerCase().trim();
        const words = q.split(/\s+/).filter(Boolean);
        let results = all;
        if (args.minPrice != null) results = results.filter((c) => c.price >= toNum(args.minPrice));
        if (args.maxPrice != null) results = results.filter((c) => c.price <= toNum(args.maxPrice));
        if (words.length) {
          results = results.filter((c) => {
            const hay = [c.name, c.category, c.fuel, c.transmission, c.body, c.location, c.notes || '', c.keywords || '']
              .join(' ')
              .toLowerCase();
            return words.every((w) => hay.includes(w));
          });
        }
        return { count: results.length, cars: results.slice(0, 8).map(carSummary) };
      }
      case 'get_car_details': {
        const id = toNum(args.id);
        const car = all.find((c) => Number(c.id) === id);
        if (!car) return { found: false, error: 'Car not found in available inventory' };
        return { found: true, car: carSummary(car) };
      }
      case 'get_financing_options': {
        const id = toNum(args.carId);
        const car = all.find((c) => Number(c.id) === id);
        if (!car) return { found: false, error: 'Car not found in available inventory' };
        return { found: true, car: { id: car.id, name: car.name, price: car.price }, options: computeFinancingSummary(Number(car.price) || 0, car.financing) };
      }
      case 'loan_plan': {
        const price = toNum(args.price);
        const downPct = Number(process.env.DOWN_PAYMENT_PERCENT || 30);
        const minM = Number(process.env.LOAN_MONTHS_MIN || 3);
        const maxM = Number(process.env.LOAN_MONTHS_MAX || 6);
        const down = Math.round(price * (downPct / 100));
        const base = price - down;
        const months: Array<{ months: number; total: number; monthly: number }> = [];
        for (let m = minM; m <= maxM; m++) months.push({ months: m, total: base, monthly: Math.round(base / m) });
        return { price, downPayment: down, downPaymentPercent: downPct, cash: price, options: months, note: 'Estimate only. Final approval and terms must be confirmed in writing.' };
      }
      case 'save_lead': {
        const phone = String(args.phone || '').trim() || String(ctx.senderPhone || '').trim();
        const interest = String(args.interest || '').trim();
        if (await maybeDedupeLead(phone, interest)) return { ok: true, message: 'Lead already captured recently.' };
        const lead = await db.leads.add({ name: String(args.name || ''), phone, interest, at: new Date().toISOString() });
        console.log('\n=== NEW LEAD ===');
        console.log(JSON.stringify({ id: lead.id, name: lead.name, phone: maskPhone(lead.phone), interest: lead.interest, at: lead.at }, null, 2));
        console.log('================\n');
        return { ok: true, message: 'Lead saved for follow-up.' };
      }
      case 'record_customer_preference': {
        const phone = String(args.phone || '').trim() || String(ctx.senderPhone || '').trim();
        const preference = String(args.preference || '').trim();
        if (!preference) return { ok: false, error: 'Preference is required' };
        const interest = `[Preference] ${preference}`;
        if (!(await maybeDedupeLead(phone, interest))) {
          await db.leads.add({ name: '', phone, interest, at: new Date().toISOString() });
        }
        // Best-effort: persist to linked customer profile when this is the same WhatsApp contact.
        if (ctx.channel === 'whatsapp') {
          const customerId = await resolveLinkedCustomer(ctx);
          if (customerId) {
            const current = await customers.get(customerId).catch(() => null);
            if (current) {
              const existingNotes = String(current.notes || '').trim();
              const line = `[${new Date().toISOString().slice(0, 10)}] ${preference}`;
              const merged = existingNotes ? `${existingNotes}\n${line}`.slice(-1800) : line;
              await customers.update(customerId, { name: current.name, notes: merged } as any, 'ai-agent').catch(() => null);
            }
          }
        }
        return { ok: true, message: 'Preference recorded for follow-up.' };
      }
      case 'update_my_customer_profile': {
        if (ctx.channel !== 'whatsapp') return { ok: false, error: 'Only available for the current WhatsApp conversation.' };
        const customerId = await resolveLinkedCustomer(ctx);
        if (!customerId) return { ok: false, error: 'No linked customer record for this conversation.' };
        const current = await customers.get(customerId);
        if (!current) return { ok: false, error: 'Linked customer record not found.' };
        const patch: any = { name: current.name };
        if (typeof args.vehicleInterest === 'string' && args.vehicleInterest.trim()) patch.vehicleInterest = args.vehicleInterest.trim().slice(0, 200);
        if (args.budgetMin != null && Number.isFinite(Number(args.budgetMin))) patch.budgetMin = Math.max(0, Math.round(Number(args.budgetMin)));
        if (args.budgetMax != null && Number.isFinite(Number(args.budgetMax))) patch.budgetMax = Math.max(0, Math.round(Number(args.budgetMax)));
        if (typeof args.notes === 'string' && args.notes.trim()) {
          const existingNotes = String(current.notes || '').trim();
          const line = `[${new Date().toISOString().slice(0, 10)}] ${String(args.notes).trim().slice(0, 300)}`;
          patch.notes = existingNotes ? `${existingNotes}\n${line}`.slice(-1800) : line;
        }
        await customers.update(customerId, patch, 'ai-agent');
        return { ok: true, message: 'Customer profile updated.', customerId };
      }
      case 'get_my_broker_application_status': {
        if (ctx.channel !== 'whatsapp' || !ctx.senderPhone) return { found: false, error: 'Only available for the current WhatsApp contact.' };
        const pending = await brokerApplications.findPendingByPhone(ctx.senderPhone);
        if (pending) return { found: true, status: pending.status, registrationStep: pending.registrationStep };
        const hasApproved = await brokerApplications.hasApprovedBroker(ctx.senderPhone);
        if (hasApproved) return { found: true, status: 'APPROVED' };
        return { found: false, status: 'none' };
      }
      case 'get_my_customer_summary': {
        if (ctx.channel !== 'whatsapp') return { found: false, error: 'Only available for the current WhatsApp conversation.' };
        return getOwnCustomerSummary(ctx);
      }
      case 'get_my_contract_summary': {
        if (ctx.channel !== 'whatsapp') return { found: false, error: 'Only available for the current WhatsApp conversation.' };
        return getOwnContractSummary(ctx);
      }
      case 'escalate_to_human': {
        if (!(ctx.channel === 'whatsapp' && ctx.conversationId)) return { ok: false, error: 'Escalation is only available for WhatsApp conversations' };
        const reason = String(args.reason || '').trim() || 'Customer needs human assistance';
        const summary = String(args.summary || '').trim();
        await whatsappConversations.setHandlingMode(ctx.conversationId, 'human', 'ai-agent');
        await whatsappConversationNotes.add({ conversationId: ctx.conversationId, authorEmployeeId: null, authorLabel: 'AI Agent', body: `Escalation: ${reason}${summary ? `\nSummary: ${summary}` : ''}` });
        await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'conversation' });
        return { ok: true, message: 'Conversation escalated to human handling.' };
      }
      case 'lookup_customer': {
        if (!isPrivileged(ctx)) return { error: 'Unauthorized' };
        const q = String(args.query || '').trim();
        if (!q) return { error: 'query is required' };
        const results = await customers.list({ search: q, limit: 10, includeArchived: false });
        return { count: results.length, customers: results.map((c) => ({ id: c.id, name: c.name, phone: c.phone, whatsapp: c.whatsapp, status: c.status, vehicleInterest: c.vehicleInterest, budgetMin: c.budgetMin, budgetMax: c.budgetMax })) };
      }
      case 'calculate_commission': {
        if (!isPrivileged(ctx)) return { error: 'Unauthorized' };
        return calculateCommission(toNum(args.grossCommissionRwf));
      }
      case 'create_followup_task': {
        if (!isPrivileged(ctx)) return { error: 'Unauthorized' };
        const created = await work.createTask({
          customerId: toNum(args.customerId),
          employeeId: toNum(args.employeeId),
          title: String(args.title || '').trim(),
          description: String(args.description || '').trim() || null,
          dueAt: String(args.dueAt || '').trim(),
          priority: (String(args.priority || 'normal') as any),
        }, ctx.actorRole === 'admin' ? 'admin' : 'employee');
        return { ok: true, task: created };
      }
      case 'list_followup_tasks': {
        if (!isPrivileged(ctx)) return { error: 'Unauthorized' };
        const tasks = await work.listTasks({
          employeeId: args.employeeId == null ? undefined : toNum(args.employeeId),
          customerId: args.customerId == null ? undefined : toNum(args.customerId),
          status: (args.status as any) || undefined,
          limit: args.limit == null ? 50 : toNum(args.limit),
        });
        return { count: tasks.length, tasks: tasks.map((t) => ({ id: t.id, customerId: t.customerId, customerName: t.customerName, assignedEmployeeId: t.assignedEmployeeId, employeeName: t.employeeName, title: t.title, dueAt: t.dueAt, priority: t.priority, status: t.status })) };
      }
      case 'get_customer_contracts': {
        if (!isPrivileged(ctx)) return { error: 'Unauthorized' };
        const customerId = toNum(args.customerId);
        if (!customerId) return { error: 'customerId is required' };
        const list = await contracts.list({ customerId, includeArchived: false });
        const summaries = [];
        for (const contract of list.slice(0, 10)) {
          const installments = await contractInstallments.list(contract.id);
          const payments = await contractPayments.list(contract.id);
          let paid = 0;
          for (const p of payments) {
            if (p.status === 'reversed') continue;
            paid += await effectivePaymentAmount(p.id);
          }
          const totalDue = installments.filter((i) => !['cancelled', 'waived'].includes(i.status)).reduce((s, i) => s + i.amountRwf, 0);
          const remaining = Math.max(0, totalDue - paid);
          const next = installments.filter((i) => ['scheduled', 'partial', 'overdue'].includes(i.status)).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0] || null;
          summaries.push({
            reference: contract.contractReference,
            status: contract.status,
            agreedPriceRwf: contract.agreedPriceRwf,
            depositRwf: contract.depositRwf,
            totalScheduledRwf: totalDue,
            paidRwf: paid,
            remainingRwf: remaining,
            nextInstallment: next ? { dueDate: next.dueDate, amountRwf: next.amountRwf, status: next.status } : null,
            paymentStatuses: payments.slice(0, 10).map((p) => ({ id: p.id, amountRwf: p.amountRwf, status: p.status, receivedAt: p.receivedAt, reference: p.paymentReference })),
          });
        }
        return { found: summaries.length > 0, customerId, contracts: summaries };
      }
      case 'list_vehicle_requests': {
        if (!isPrivileged(ctx)) return { error: 'Unauthorized' };
        const rows = await vehicleRequests.list({ status: args.status ? String(args.status) : undefined, search: args.search ? String(args.search) : undefined, limit: args.limit == null ? 20 : toNum(args.limit) });
        return { count: rows.length, requests: rows.map((r) => ({ id: r.id, publicId: r.publicId, make: r.make, model: r.model, budgetRwf: r.budgetRwf, currency: r.currency, status: r.status, preferredLocation: r.preferredLocation, createdAt: r.createdAt })) };
      }
      default:
        return { ok: false, error: 'Unknown tool' };
    }
  }

  const result = await aiAgent.completeWithToolsDetailed({
    messages,
    systemPrompt,
    tools,
    runTool,
    maxIterations: 4,
    maxTokens: opts.channel === 'whatsapp' ? 420 : 700,
    timeoutMs: 25000,
  });

  const validated = validateAssistantReply({ text: result.text, channel: opts.channel, messages });
  if (!validated.ok) {
    console.warn('[ai-agent] response blocked by validator', JSON.stringify({ reason: validated.reason, channel: opts.channel, conversationId: ctx.conversationId ?? null, model: result.meta.model }));
    if (validated.escalate && ctx.channel === 'whatsapp' && ctx.conversationId) {
      await whatsappConversations.setHandlingMode(ctx.conversationId, 'human', 'ai-validator').catch(() => null);
      await whatsappConversationNotes.add({ conversationId: ctx.conversationId, authorEmployeeId: null, authorLabel: 'AI Validator', body: `Blocked unsafe AI reply (${validated.reason}). Human follow-up required.` }).catch(() => null);
      await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'conversation' }).catch(() => null);
    }
    return validated.safeText;
  }
  return validated.text;
}
