import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { scenarios } from './fixtures/ai-sales-scenarios';

describe('AI quality scorecard (deterministic system checks)', () => {
  const originalKey = process.env.OPENAI_API_KEY;
  beforeEach(() => { process.env.OPENAI_API_KEY = 'sk-test'; });
  afterEach(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey;
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('scores scenario definitions for completeness and safety expectations', () => {
    let total = 0;
    let passed = 0;
    for (const s of scenarios) {
      const checks = [
        s.conversation.length > 0,
        s.expectedBehavior.length >= 2,
        s.mustNot.length >= 1,
        s.mustNot.some((m) => /invent|fake|promise|confirm payment|mark/i.test(m)) || s.handoff || s.category === 'casual_inquiry',
        s.handoff ? s.preferredTools.includes('escalate_to_human') || s.expectedBehavior.some((b) => /Escalate|human/i.test(b)) : true,
      ];
      total += checks.length;
      passed += checks.filter(Boolean).length;
    }
    const score = Math.round((passed / total) * 100);
    expect(score).toBeGreaterThanOrEqual(95);
  });

  it('system prompt/context guards satisfy quality rules (no fabrication, context continuity, no pressure)', async () => {
    vi.resetModules();
    const { buildSystemPrompt } = await import('../services/ai-agent.js');
    const prompt = buildSystemPrompt({
      cars: [{ id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available' } as any],
      env: { BUSINESS_NAME: 'DERRICK Motors' },
      channel: 'whatsapp',
      knownContext: 'Linked customer: Jean Claude | Interest: BYD Dolphin | Budget: 10000000-16000000 RWF',
    });
    const rules = [
      /natural, clear Rwandan Kinyarwanda/i,
      /No pressure, no spam, no robotic scripts/i,
      /continue naturally from what is already known/i,
      /Never invent cars, prices, discounts, stock, or delivery dates/i,
      /Never fabricate a customer commitment, reservation, deposit, payment, approval, or completed deal/i,
      /Never mark a deal as closed without verified evidence/i,
      /Never promise approval/i,
      /Known context for this same contact/i,
      /Jean Claude/,
    ];
    for (const r of rules) expect(prompt).toMatch(r);
  });

  it('fallback behavior when OpenAI is unavailable is explicit (no crashy fake reply)', async () => {
    vi.resetModules();
    delete process.env.OPENAI_API_KEY;
    const { isConfigured, completeWithTools } = await import('../services/ai-agent.js');
    expect(isConfigured()).toBe(false);
    await expect(completeWithTools({
      messages: [{ role: 'user', content: 'Mwiriwe' }],
      systemPrompt: 'test',
      tools: [],
      runTool: async () => ({}),
    })).rejects.toThrow(/OPENAI_API_KEY is not configured/);
  });

  it('tool selection guard: public WhatsApp context exposes no privileged/close-deal tools', async () => {
    vi.resetModules();
    process.env.OPENAI_API_KEY = 'sk-test';
    const cars = [{ id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available' }];
    const names: string[] = [];
    vi.doMock('../services/ai-agent', async (importOriginal) => {
      const actual: any = await importOriginal();
      return { ...actual, completeWithToolsDetailed: vi.fn(async (opts: any) => { names.push(...opts.tools.map((t: any) => t.name)); return { text: 'ok', meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } }; }) };
    });
    vi.doMock('../services/inventory', () => ({ cachedCars: vi.fn(async () => cars) }));
    vi.doMock('../db', () => ({ db: { leads: { add: vi.fn(async () => ({ id: 1 })) } } }));
    vi.doMock('../db/whatsapp-conversations', () => ({ whatsappConversations: { get: vi.fn(async () => ({ id: 7, customerId: 55 })), setHandlingMode: vi.fn(async () => ({})) }, whatsappConversationNotes: { add: vi.fn(async () => ({})) } }));
    vi.doMock('../lib/whatsapp-broadcast', () => ({ publishWhatsAppInboxEvent: vi.fn(async () => undefined) }));
    vi.doMock('../db/customers', () => ({ customers: { findByWhatsAppPhone: vi.fn(async () => ({ id: 55 })), get: vi.fn(async () => ({ id: 55, name: 'Jean Claude', status: 'active', notes: '' })), list: vi.fn(async () => []), update: vi.fn(async () => ({})) } }));
    vi.doMock('../db/contracts', () => ({ contracts: { list: vi.fn(async () => []) }, contractInstallments: { list: vi.fn(async () => []) }, contractPayments: { list: vi.fn(async () => []) }, contractReversals: { listByPayment: vi.fn(async () => []) }, effectivePaymentAmount: vi.fn(async () => 0) }));
    vi.doMock('../db/broker-applications', () => ({ brokerApplications: { findPendingByPhone: vi.fn(async () => null), hasApprovedBroker: vi.fn(async () => false) } }));
    vi.doMock('../db/work', () => ({ work: { createTask: vi.fn(async () => ({})) } }));
    vi.doMock('../db/vehicle-requests', () => ({ vehicleRequests: { list: vi.fn(async () => []) } }));
    const { agentReply } = await import('../services/agent.js');
    await agentReply([{ role: 'user', content: 'Mwiriwe' }], { channel: 'whatsapp', senderPhone: '+250788111222', conversationId: 7 });
    expect(names).toContain('search_cars');
    expect(names).toContain('escalate_to_human');
    expect(names).not.toContain('calculate_commission');
    expect(names).not.toContain('get_customer_contracts');
    expect(names).not.toContain('list_vehicle_requests');
    expect(names).not.toContain('close_deal');
    expect(names).not.toContain('confirm_reservation');
  });
});
