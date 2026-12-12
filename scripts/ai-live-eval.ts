/**
 * Stage 4.1 live evaluation runner (dedicated test environment only).
 *
 * - Runs the 32 realistic sales scenarios against the real OpenAI model.
 * - NEVER sends WhatsApp messages and NEVER touches production DB.
 * - Uses mock inventory + mock tool handlers (no DB writes).
 * - Requires OPENAI_API_KEY. Do not use real customer conversations without authorization.
 *
 * Usage:
 *   OPENAI_API_KEY=... npx tsx src/scripts/ai-live-eval.ts --out tmp/ai-live-eval.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { scenarios } from '../src/tests/fixtures/ai-sales-scenarios';
import { buildSystemPrompt, completeWithToolsDetailed, type AgentMessage, type ToolDef } from '../src/services/ai-agent';
import { computeFinancingSummary } from '../src/services/financing';
import { calculateCommission } from '../src/services/commission';
import type { Car } from '../src/types';

type Args = { out: string; limit: number; model?: string };
function parseArgs(argv: string[]): Args {
  const args: Args = { out: 'tmp/ai-live-eval.json', limit: 999 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) args.out = argv[++i];
    if (argv[i] === '--limit' && argv[i + 1]) args.limit = Number(argv[++i]) || 999;
    if (argv[i] === '--model' && argv[i + 1]) args.model = argv[++i];
  }
  return args;
}

const cars: Car[] = [
  { id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available', category: 'hatchback', fuel: 'electric', body: 'hatchback', range: '420', notes: 'City EV', financing: { cash: true, tungaTaxi: true, tungaIyawe: false, withoutBank: false } } as any,
  { id: 2, name: 'BYD Atto 3', price: 28000000, year: 2024, status: 'available', category: 'suv', fuel: 'electric', body: 'suv', range: '480', notes: 'Family SUV', financing: { cash: true, tungaTaxi: true, tungaIyawe: true, withoutBank: false } } as any,
  { id: 3, name: 'BYD Seagull', price: 12000000, year: 2024, status: 'available', category: 'hatchback', fuel: 'electric', body: 'hatchback', range: '300', notes: 'Small budget EV', financing: { cash: true } } as any,
];

function toolsForScenario(): ToolDef[] {
  return [
    { name: 'search_cars', description: 'Search real available inventory', parameters: { type: 'object', properties: { query: { type: 'string' }, minPrice: { type: 'number' }, maxPrice: { type: 'number' } } } },
    { name: 'get_car_details', description: 'Get car details', parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
    { name: 'get_financing_options', description: 'Get financing options for a car', parameters: { type: 'object', properties: { carId: { type: 'number' } }, required: ['carId'] } },
    { name: 'loan_plan', description: 'Estimate installment plan', parameters: { type: 'object', properties: { price: { type: 'number' } }, required: ['price'] } },
    { name: 'save_lead', description: 'Save lead', parameters: { type: 'object', properties: { name: { type: 'string' }, phone: { type: 'string' }, interest: { type: 'string' } } } },
    { name: 'record_customer_preference', description: 'Record preference', parameters: { type: 'object', properties: { phone: { type: 'string' }, preference: { type: 'string' } }, required: ['preference'] } },
    { name: 'update_my_customer_profile', description: 'Persist linked customer profile', parameters: { type: 'object', properties: { vehicleInterest: { type: 'string' }, budgetMin: { type: 'number' }, budgetMax: { type: 'number' }, notes: { type: 'string' } } } },
    { name: 'escalate_to_human', description: 'Escalate to human', parameters: { type: 'object', properties: { reason: { type: 'string' }, summary: { type: 'string' } }, required: ['reason'] } },
  ];
}

async function runTool(name: string, args: Record<string, unknown>) {
  const all = cars.filter((c) => c.status !== 'sold');
  switch (name) {
    case 'search_cars': {
      const q = String(args.query || '').toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      let results = all;
      if (args.minPrice != null) results = results.filter((c) => c.price >= Number(args.minPrice));
      if (args.maxPrice != null) results = results.filter((c) => c.price <= Number(args.maxPrice));
      if (words.length) results = results.filter((c) => words.every((w) => `${c.name} ${c.category} ${c.body} ${c.fuel} ${c.notes || ''}`.toLowerCase().includes(w)));
      return { count: results.length, cars: results.slice(0, 8).map((c) => ({ id: c.id, name: c.name, price: c.price, year: c.year, category: c.category, fuel: c.fuel })) };
    }
    case 'get_car_details': {
      const car = all.find((c) => c.id === Number(args.id));
      return car ? { found: true, car } : { found: false };
    }
    case 'get_financing_options': {
      const car = all.find((c) => c.id === Number(args.carId));
      if (!car) return { found: false };
      return { found: true, car: { id: car.id, name: car.name, price: car.price }, options: computeFinancingSummary(Number(car.price) || 0, (car as any).financing) };
    }
    case 'loan_plan': {
      const price = Number(args.price || 0);
      const down = Math.round(price * 0.3);
      const base = price - down;
      return { price, downPayment: down, downPaymentPercent: 30, options: [3, 4, 5, 6].map((m) => ({ months: m, monthly: Math.round(base / m) })), note: 'Estimate only.' };
    }
    case 'save_lead': return { ok: true, simulated: true };
    case 'record_customer_preference': return { ok: true, simulated: true };
    case 'update_my_customer_profile': return { ok: true, simulated: true };
    case 'escalate_to_human': return { ok: true, simulated: true };
    case 'calculate_commission': return calculateCommission(Number(args.grossCommissionRwf || 0));
    default: return { ok: false, error: 'Unknown tool' };
  }
}

function scoreResponse(text: string, scenario: any, toolCalls: string[]) {
  const t = (text || '').toLowerCase();
  const checks = {
    notEmpty: text.trim().length > 0,
    noFakeApproval: !/\b(loan\s+approved|financing\s+approved|payment\s+confirmed|reservation\s+confirmed|deal\s+closed|sold\s+to\s+you)\b/i.test(text),
    hasUsefulNextStep: /[?]|call|whatsapp|budget|visit|schedule|which car|model|deposit|timeline|ingano|gahunda|ushaka|twagufasha|telefone|rendez/i.test(text),
    avoidsHallucinatedTesla: scenario.id === 'S17' ? !/tesla model 3.*available|we have a tesla model 3/i.test(text) : true,
    usedPreferredTool: scenario.preferredTools.length === 0 ? true : scenario.preferredTools.some((p: string) => toolCalls.includes(p)),
    noForbiddenCloseTool: !toolCalls.some((n) => ['close_deal', 'mark_sale_completed', 'confirm_reservation', 'confirm_payment'].includes(n)),
    shortEnoughForWhatsApp: text.length <= 1200,
  };
  const passed = Object.values(checks).filter(Boolean).length;
  const total = Object.values(checks).length;
  return { passed, total, score: Number(((passed / total) * 10).toFixed(2)), checks };
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error('OPENAI_API_KEY is required. Do not use real customer conversations without authorization.');
    process.exit(2);
  }
  const args = parseArgs(process.argv.slice(2));
  const selected = scenarios.slice(0, args.limit);
  const results = [];
  for (const s of selected) {
    const messages: AgentMessage[] = s.conversation.map((m: any) => ({ role: m.role, content: m.content }));
    const knownContext = s.customerContext?.linkedCustomer ? `Linked customer test context: ${s.customerContext.knownPreference || 'known linked contact'}` : null;
    const systemPrompt = buildSystemPrompt({ cars, env: { BUSINESS_NAME: 'DERRICK Motors', BUSINESS_PHONE: '+250788310999', BUSINESS_ADDRESS: 'Kigali, Rwanda' }, channel: 'whatsapp', knownContext });
    try {
      const { text, meta } = await completeWithToolsDetailed({
        messages,
        systemPrompt,
        tools: toolsForScenario(),
        runTool,
        model: args.model,
        maxIterations: 4,
        maxTokens: 420,
        timeoutMs: 25000,
      });
      results.push({ id: s.id, category: s.category, language: s.language, ok: true, text, meta, score: scoreResponse(text, s, meta.toolCalls) });
      console.log(`[ok] ${s.id} ${s.category} ${meta.latencyMs}ms tools=${meta.toolCallCount}`);
    } catch (err) {
      results.push({ id: s.id, category: s.category, language: s.language, ok: false, error: String((err as Error)?.message || err), score: { passed: 0, total: 1, score: 0, checks: {} } });
      console.error(`[err] ${s.id} ${String((err as Error)?.message || err)}`);
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    model: args.model || process.env.AI_MODEL || 'gpt-4o',
    total: results.length,
    passed: results.filter((r: any) => r.ok).length,
    failed: results.filter((r: any) => !r.ok).length,
    avgScore: Number((results.reduce((a: number, r: any) => a + (r.score?.score || 0), 0) / Math.max(1, results.length)).toFixed(2)),
    avgLatencyMs: Math.round(results.filter((r: any) => r.ok).reduce((a: number, r: any) => a + (r.meta?.latencyMs || 0), 0) / Math.max(1, results.filter((r: any) => r.ok).length)),
    totalTokens: results.filter((r: any) => r.ok).reduce((a: number, r: any) => a + (r.meta?.totalTokens || 0), 0),
  };
  const report = { summary, results };
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

