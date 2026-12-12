// Shared AI brain for the website chat widget and the WhatsApp assistant.
// OpenAI-only by product decision.

import OpenAI from 'openai';
import type { Car } from '../types';
import { config } from '../config';

export type AgentRole = 'user' | 'assistant';
export interface AgentMessage {
  role: AgentRole;
  content: string;
}
export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export type RunTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export interface AiCompletionMeta {
  model: string;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  toolCalls: string[];
  toolCallCount: number;
  iterations: number;
  finishReason: string | null;
  errorClass?: string;
  errorMessage?: string;
}

/**
 * True when OpenAI is configured. Checked before a chat request so a missing
 * key is reported as "assistant unavailable" instead of surfacing as a 500.
 */
export function isConfigured(): boolean {
  return Boolean((process.env.OPENAI_API_KEY || '').trim());
}

function businessInfo(env: Record<string, string | undefined>) {
  return {
    name: env.BUSINESS_NAME || 'DERRICK Motors',
    phone: env.BUSINESS_PHONE || '',
    address: env.BUSINESS_ADDRESS || 'Kigali, Rwanda',
    owner: env.OWNER_NAME || '',
  };
}

function carLine(c: Car): string {
  const parts = [
    `ID:${c.id}`,
    c.name || '',
    c.year ? `year:${c.year}` : '',
    c.category ? `category:${c.category}` : '',
    c.fuel ? `fuel:${c.fuel}` : '',
    c.transmission ? `transmission:${c.transmission}` : '',
    c.body ? `body:${c.body}` : '',
    c.color ? `color:${c.color}` : '',
    c.mileage ? `km:${c.mileage}` : '',
    c.range ? `range:${c.range}` : '',
    c.battery ? `battery:${c.battery}` : '',
    `price:${c.price} RWF`,
    c.location ? `location:${c.location}` : '',
    c.image ? `photo:${c.image}` : '',
  ];
  const base = parts.filter(Boolean).join(' | ');
  return c.notes ? base + ' | ' + c.notes : base;
}

export function buildSystemPrompt(opts: {
  cars: Car[];
  env: Record<string, string | undefined>;
  channel?: 'web' | 'whatsapp';
  knownContext?: string | null;
}): string {
  const biz = businessInfo(opts.env);
  const inv = opts.cars && opts.cars.length ? opts.cars.map(carLine).join('\n') : '(No cars available right now)';
  const channel = opts.channel || 'web';
  return [
    `You are "${biz.name}" AI Sales Agent in Rwanda. ${biz.name} is an independent electric-vehicle broker/dealer: we help customers find, compare, finance, and buy battery-electric vehicles (BEVs). Never recommend petrol, diesel, or hybrid vehicles.`,
    '',
    'LANGUAGE & TONE:',
    '- Primary language: natural, clear Rwandan Kinyarwanda. Sound like a real helpful salesperson, calm and human.',
    '- If the customer writes in English, reply in English. If they write in French, reply in French. If they mix Kinyarwanda/English/French, match them naturally (mainly Kinyarwanda when they use it).',
    '- Keep messages short, warm, respectful, and practical (WhatsApp-friendly). Ask one useful next question at a time. No pressure, no spam, no robotic scripts.',
    '- Never mention being an AI model unless directly asked.',
    '',
    'SALES INTELLIGENCE (use conversation history):',
    '- Detect intent from context: casual inquiry, serious buyer, financing inquiry, or ready-to-buy prospect. Do not label the customer bluntly; respond appropriately.',
    '- Qualify gently when useful: budget range, preferred vehicle type/model, cash vs installments, deposit capacity, and purchase timeline.',
    '- If the conversation was interrupted, continue naturally from what is already known. Do not repeat the same long greeting or questions.',
    '- Recommend only real available cars from inventory that fit the need/budget. Give 1-3 good options, not a dump.',
    '- Move toward a helpful next step: real options, financing estimate, visit/call timing, or human handover when needed.',
    '- When budget is tight, ask the maximum budget they can stretch to, then search again.',
    '',
    'DEAL STAGE RULES (be precise):',
    '- Inquiry: browsing/asking. Qualified opportunity: need/budget/payment method/timeline is known. Reservation: only when staff/system has confirmed a real reservation. Completed sale: only when verified by staff/contract/payment evidence.',
    '- Never fabricate a customer commitment, reservation, deposit, payment, approval, or completed deal. Never mark a deal as closed without verified evidence.',
    '',
    'CURRENT CAR INVENTORY (real CRM data):',
    inv,
    '',
    'TOOLS AND CRM RULES:',
    '- Use search_cars for availability, prices, model matching, and budget filtering. Never guess inventory.',
    '- Use get_car_details before giving detailed specs for a specific car.',
    '- Use get_financing_options for real vehicle payment methods/deposit/terms. Use loan_plan only for installment estimates ("ideni", "loan", "kwishyura buhoro buhoro").',
    '- Use save_lead when the customer shares contact details or clearly asks to be called/WhatsApped/booked; include what they want and budget in interest.',
    '- Use record_customer_preference to save important buying preferences/intent (budget, model, timing, financing, deposit capacity) when learned.',
    "- Use update_my_customer_profile (WhatsApp, linked customer only) to persist structured preference fields when confidently known. Never invent values.",
    "- For WhatsApp: use get_my_customer_summary / get_my_contract_summary / get_my_broker_application_status only for the same linked contact when relevant. Never expose another person's data.",
    '- Use escalate_to_human when the customer asks for a human, is upset, negotiates price/discount, requests a final deal/approval/reservation confirmation, gives payment proof, or the request is sensitive/unclear.',
    '',
    'BUSINESS RULES (must follow):',
    '- Prices and availability come only from CRM/inventory tools. Never invent cars, prices, discounts, stock, or delivery dates.',
    '- Payment methods depend on the vehicle: Cash (full payment), Tunga Taxi (10% deposit, subject to provider approval), Tunga Iyawe (20% deposit, subject to provider approval), and Without Bank (direct installments only when enabled for that vehicle). Never promise approval.',
    '- For financing/loan questions: give estimates only, and say final approval/terms are confirmed by the provider/team in writing.',
    '- Derrick Motors is an independent car broker. Do not claim to own every showroom car.',
    '- Commission rules (internal truth): showroom partner share is 20% of commission; referrer reward is 10% of the net commission Derrick Motors retains after the showroom partner share. Never promise payout/approval; use calculate_commission only in privileged internal context.',
    '- Never expose confidential financial or customer information to unauthorized users. Do not confirm referrals, assign showroom partners, confirm showroom visits, approve loans, confirm purchases, promise commission/referral share, or confirm payment received. Escalate these to a human.',
    '',
    opts.knownContext ? `Known context for this same contact (use only if relevant; may be incomplete):\n${opts.knownContext}` : '',
    `CONTACT: ${biz.address}. Phone: ${biz.phone || '-'}. WhatsApp: https://wa.me/250796882681`,
    `Channel: ${channel}.`,
  ].filter((line) => line !== '').join('\n');
}

export function classifyAiError(err: unknown): string {
  const anyErr = err as any;
  const status = Number(anyErr?.status || anyErr?.response?.status || 0);
  const code = String(anyErr?.code || anyErr?.error?.code || '').toLowerCase();
  const message = String(anyErr?.message || '').toLowerCase();
  if (status === 401 || status === 403 || code.includes('auth') || code.includes('api_key')) return 'auth_error';
  if (status === 429 || code.includes('rate') || message.includes('rate limit')) return 'rate_limit';
  if (status === 400 || status === 404 || status === 422) return 'bad_request';
  if (status >= 500) return 'server_error';
  if (code.includes('timeout') || message.includes('timeout') || code === 'etimedout' || code === 'abort') return 'timeout';
  if (code.includes('enotfound') || code.includes('econn') || message.includes('network') || message.includes('fetch failed')) return 'network_error';
  if (message.includes('openai_api_key')) return 'config_error';
  return 'unknown_error';
}

function logAiMeta(meta: AiCompletionMeta): void {
  const safe = { ...meta };
  console.info('[ai-agent]', JSON.stringify(safe));
}

export async function completeWithToolsDetailed(opts: {
  messages: AgentMessage[];
  systemPrompt: string;
  tools: ToolDef[];
  runTool: RunTool;
  model?: string;
  maxIterations?: number;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<{ text: string; meta: AiCompletionMeta }> {
  const { messages, systemPrompt, tools, runTool } = opts;
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  const selectedModel = (opts.model || config.aiModel || 'gpt-4o').trim() || 'gpt-4o';
  const maxIterations = Math.max(1, Math.min(opts.maxIterations ?? 4, 6));
  const maxTokens = Math.max(120, Math.min(opts.maxTokens ?? 500, 1200));
  const timeoutMs = Math.max(5000, Math.min(opts.timeoutMs ?? 25000, 60000));
  const started = Date.now();
  const meta: AiCompletionMeta = {
    model: selectedModel,
    latencyMs: 0,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    toolCalls: [],
    toolCallCount: 0,
    iterations: 0,
    finishReason: null,
  };

  if (!apiKey) {
    meta.latencyMs = Date.now() - started;
    meta.errorClass = 'config_error';
    meta.errorMessage = 'OPENAI_API_KEY is not configured';
    logAiMeta(meta);
    throw new Error('OPENAI_API_KEY is not configured');
  }

  const client = new OpenAI({ apiKey, timeout: timeoutMs, maxRetries: 1 });
  let msgs: Array<Record<string, unknown>> = [
    { role: 'system', content: systemPrompt },
    ...messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
  ];

  try {
    for (let i = 0; i < maxIterations; i++) {
      meta.iterations = i + 1;
      const resp = await client.chat.completions.create({
        model: selectedModel,
        messages: msgs as never,
        tools: tools.length
          ? tools.map((t) => ({
              type: 'function' as const,
              function: { name: t.name, description: t.description, parameters: t.parameters },
            }))
          : undefined,
        temperature: 0.4,
        max_tokens: maxTokens,
      });

      const usage = (resp as any).usage;
      if (usage) {
        meta.promptTokens = Number(usage.prompt_tokens ?? meta.promptTokens ?? 0);
        meta.completionTokens = Number(usage.completion_tokens ?? 0) + Number(meta.completionTokens ?? 0);
        meta.totalTokens = Number(usage.total_tokens ?? 0) + Number(meta.totalTokens ?? 0);
      }

      const choice = resp.choices[0];
      meta.finishReason = String(choice?.finish_reason || meta.finishReason || '');
      const msg = choice?.message as unknown as {
        content: string | null;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
      if (msg?.tool_calls?.length) {
        const calls = await Promise.all(
          msg.tool_calls.map(async (tc) => {
            meta.toolCalls.push(tc.function.name);
            meta.toolCallCount += 1;
            let args: Record<string, unknown> = {};
            try { args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>; } catch { args = {}; }
            const out = await runTool(tc.function.name, args);
            return { role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) } as Record<string, unknown>;
          })
        );
        msgs = [...msgs, { role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls }, ...calls];
        continue;
      }
      const text = String(msg?.content || '').trim() || 'No reply could be generated.';
      meta.latencyMs = Date.now() - started;
      logAiMeta(meta);
      return { text, meta };
    }
    meta.latencyMs = Date.now() - started;
    meta.errorClass = 'tool_loop_limit';
    logAiMeta(meta);
    return { text: 'Mumbabarire, ndakeneye umwanya muto wo kubikurikirana neza. Ushobora kumbwira mu magambo make icyo ukeneye, cyangwa nguhuza n\'umukozi wa Derrick Motors?', meta };
  } catch (err) {
    meta.latencyMs = Date.now() - started;
    meta.errorClass = classifyAiError(err);
    meta.errorMessage = String((err as Error)?.message || 'Unknown AI error').slice(0, 200);
    logAiMeta(meta);
    throw err;
  }
}

export async function completeWithTools(opts: {
  messages: AgentMessage[];
  systemPrompt: string;
  tools: ToolDef[];
  runTool: RunTool;
  model?: string;
}): Promise<string> {
  const result = await completeWithToolsDetailed(opts);
  return result.text;
}
