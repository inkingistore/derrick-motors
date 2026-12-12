import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const originalKey = process.env.OPENAI_API_KEY;
const originalModel = process.env.AI_MODEL;

async function loadAgentModules() {
  vi.resetModules();
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.AI_MODEL = 'gpt-4o';

  const cars = [
    { id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available', category: 'hatchback', fuel: 'electric', notes: 'Good city EV', financing: { cash: true, tungaTaxi: true, tungaIyawe: false, withoutBank: false } },
    { id: 2, name: 'BYD Atto 3', price: 28000000, year: 2024, status: 'available', category: 'suv', fuel: 'electric', notes: 'Family SUV' },
  ];

  vi.doMock('../services/inventory', () => ({
    cachedCars: vi.fn(async () => cars),
  }));
  vi.doMock('../db', () => ({
    db: { leads: { add: vi.fn(async (lead: any) => ({ id: 99, ...lead })) } },
  }));
  const notes: any[] = [];
  vi.doMock('../db/whatsapp-conversations', () => ({
    whatsappConversations: {
      get: vi.fn(async () => ({ id: 7, customerId: 55, customerPhone: '+250788111222' })),
      setHandlingMode: vi.fn(async () => ({ id: 7, handlingMode: 'human' })),
    },
    whatsappConversationNotes: { add: vi.fn(async (note: any) => { notes.push(note); return { id: 1, ...note }; }) },
  }));
  vi.doMock('../lib/whatsapp-broadcast', () => ({
    publishWhatsAppInboxEvent: vi.fn(async () => undefined),
  }));
  vi.doMock('../db/customers', () => ({
    customers: {
      findByWhatsAppPhone: vi.fn(async () => ({ id: 55 })),
      get: vi.fn(async () => ({ id: 55, name: 'Jean Claude', phone: '+250788111222', whatsapp: '+250788111222', location: 'Kigali', vehicleInterest: 'BYD Dolphin', budgetMin: 10000000, budgetMax: 16000000, status: 'active', notes: '' })),
      list: vi.fn(async () => []),
      update: vi.fn(async (_id: number, patch: any) => ({ id: 55, name: 'Jean Claude', ...patch })),
    },
  }));
  vi.doMock('../db/contracts', () => ({
    contracts: { list: vi.fn(async () => [{ id: 10, contractReference: 'CTR-2026-000001', status: 'active', agreedPriceRwf: 15000000, depositRwf: 3000000 }]) },
    contractInstallments: { list: vi.fn(async () => [{ id: 1, amountRwf: 2000000, dueDate: '2026-12-20', status: 'scheduled' }, { id: 2, amountRwf: 2000000, dueDate: '2026-11-20', status: 'paid' }]) },
    contractPayments: { list: vi.fn(async () => [{ id: 1, status: 'confirmed' }]) },
    contractReversals: { listByPayment: vi.fn(async () => []) },
    effectivePaymentAmount: vi.fn(async () => 2000000),
  }));
  vi.doMock('../db/broker-applications', () => ({
    brokerApplications: { findPendingByPhone: vi.fn(async () => null), hasApprovedBroker: vi.fn(async () => false) },
  }));
  vi.doMock('../db/work', () => ({
    work: { createTask: vi.fn(async (input: any) => ({ id: 77, ...input })) },
  }));

  const aiAgent = await import('../services/ai-agent.js');
  return { aiAgent, notes };
}

describe('AI agent (OpenAI-only)', () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.AI_MODEL = 'gpt-4o';
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = originalModel;
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('reports configured only when OPENAI_API_KEY is present', async () => {
    delete process.env.OPENAI_API_KEY;
    const mod = await import('../services/ai-agent.js');
    expect(mod.isConfigured()).toBe(false);
    process.env.OPENAI_API_KEY = 'sk-test';
    expect(mod.isConfigured()).toBe(true);
  });

  it('builds a Kinyarwanda-first sales prompt with real inventory and safety rules', async () => {
    const { buildSystemPrompt } = await import('../services/ai-agent.js');
    const prompt = buildSystemPrompt({
      cars: [{ id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available' } as any],
      env: { BUSINESS_NAME: 'DERRICK Motors', BUSINESS_PHONE: '+250788000000', BUSINESS_ADDRESS: 'Kigali' },
      channel: 'whatsapp',
    });

    expect(prompt).toContain('natural, clear Rwandan Kinyarwanda');
    expect(prompt).toContain('BYD Dolphin');
    expect(prompt).toContain('15000000');
    expect(prompt).toContain('Never invent cars, prices, discounts, stock, or delivery dates');
    expect(prompt).toContain('Never promise approval');
    expect(prompt).toContain('escalate_to_human');
    expect(prompt).toContain('Channel: whatsapp');
  });

  it('handles a Kinyarwanda sales flow through CRM tools (search/details/lead)', async () => {
    const { aiAgent } = await loadAgentModules();
    const completeSpy = vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const search = await opts.runTool('search_cars', { query: 'BYD Dolphin', maxPrice: 16000000 });
      const details = await opts.runTool('get_car_details', { id: 1 });
      const lead = await opts.runTool('save_lead', { name: 'Jean', phone: '+250788111222', interest: 'Ashaka BYD Dolphin, budget 15M RWF' });
      return { text: JSON.stringify({ searchCount: search.count, car: details.car.name, leadOk: lead.ok }), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });

    const { agentReply } = await import('../services/agent.js');
    const reply = await agentReply([{ role: 'user', content: 'Mwiriwe, ndashaka BYD Dolphin ifite amafaranga atarenze 16,000,000 RWF' }], { channel: 'whatsapp', senderPhone: '+250788111222' });
    const parsed = JSON.parse(reply);

    expect(completeSpy).toHaveBeenCalledOnce();
    expect(parsed.searchCount).toBe(1);
    expect(parsed.car).toBe('BYD Dolphin');
    expect(parsed.leadOk).toBe(true);
  });

  it('escalates WhatsApp negotiation to human handling', async () => {
    const { aiAgent, notes } = await loadAgentModules();
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const result = await opts.runTool('escalate_to_human', { reason: 'Price negotiation', summary: 'Umukiriya arasaba igabanyirizwa.' });
      return { text: JSON.stringify(result), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });

    const { agentReply } = await import('../services/agent.js');
    const reply = await agentReply([{ role: 'user', content: 'Mungabanyirize igiciro kuri iyi modoka?' }], { channel: 'whatsapp', senderPhone: '+250788111222', conversationId: 7 });
    const parsed = JSON.parse(reply);

    expect(parsed.ok).toBe(true);
    expect(notes[0].body).toContain('Price negotiation');
    expect(notes[0].body).toContain('Umukiriya arasaba igabanyirizwa');
  });

  it('returns real financing options for a car (no invented terms)', async () => {
    const { aiAgent } = await loadAgentModules();
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const result = await opts.runTool('get_financing_options', { carId: 1 });
      return { text: JSON.stringify(result), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });
    const { agentReply } = await import('../services/agent.js');
    const parsed = JSON.parse(await agentReply([{ role: 'user', content: 'Nigute nayishyura buhoro buhoro?' }], { channel: 'web' }));
    expect(parsed.found).toBe(true);
    expect(parsed.car.name).toBe('BYD Dolphin');
    expect(parsed.options.some((o: any) => o.method === 'cash')).toBe(true);
    expect(parsed.options.some((o: any) => o.method === 'tungaTaxi')).toBe(true);
  });

  it('returns own contract summary only for linked WhatsApp customer context', async () => {
    const { aiAgent } = await loadAgentModules();
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const result = await opts.runTool('get_my_contract_summary', {});
      return { text: JSON.stringify(result), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });
    const { agentReply } = await import('../services/agent.js');
    const parsed = JSON.parse(await agentReply([{ role: 'user', content: 'Nshaka kumenya uko kontaro yanjye ihagaze.' }], { channel: 'whatsapp', senderPhone: '+250788111222', conversationId: 7 }));
    expect(parsed.found).toBe(true);
    expect(parsed.contracts[0].reference).toBe('CTR-2026-000001');
    expect(parsed.contracts[0].remainingRwf).toBe(2000000);
    expect(parsed.contracts[0].nextInstallment.amountRwf).toBe(2000000);
  });

  it('does not expose own-contract tool on public web channel', async () => {
    const { aiAgent } = await loadAgentModules();
    const spy = vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const names = opts.tools.map((t: any) => t.name);
      return { text: JSON.stringify({ names }), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });
    const { agentReply } = await import('../services/agent.js');
    const parsed = JSON.parse(await agentReply([{ role: 'user', content: 'status?' }], { channel: 'web' }));
    expect(parsed.names).not.toContain('get_my_contract_summary');
    expect(parsed.names).not.toContain('get_my_customer_summary');
    expect(parsed.names).not.toContain('escalate_to_human');
  });

  it('gates privileged tools/calculations from public context', async () => {
    const { aiAgent } = await loadAgentModules();
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const names = opts.tools.map((t: any) => t.name);
      const calc = await opts.runTool('calculate_commission', { grossCommissionRwf: 1000000 });
      return { text: JSON.stringify({ names, calc }), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });
    const { agentReply } = await import('../services/agent.js');
    const parsed = JSON.parse(await agentReply([{ role: 'user', content: 'calc commission' }], { channel: 'whatsapp', senderPhone: '+250788111222' }));
    expect(parsed.names).not.toContain('calculate_commission');
    expect(parsed.names).not.toContain('lookup_customer');
    expect(parsed.calc.error).toBe('Unauthorized');
  });

  it('allows privileged internal context to use commission and CRM tools', async () => {
    const { aiAgent } = await loadAgentModules();
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const names = opts.tools.map((t: any) => t.name);
      const calc = await opts.runTool('calculate_commission', { grossCommissionRwf: 1000000 });
      return { text: JSON.stringify({ names, calc }), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });
    const { agentReply } = await import('../services/agent.js');
    const parsed = JSON.parse(await agentReply([{ role: 'user', content: 'calc commission' }], { channel: 'web', actorRole: 'admin' }));
    expect(parsed.names).toContain('calculate_commission');
    expect(parsed.names).toContain('list_followup_tasks');
    expect(parsed.names).toContain('get_customer_contracts');
    expect(parsed.names).toContain('list_vehicle_requests');
    expect(parsed.calc.derrickNetRwf).toBe(720000);
    expect(parsed.calc.referrerRewardRwf).toBe(80000);
  });

  it('does not leak contract data when WhatsApp contact is not linked to a customer', async () => {
    vi.resetModules();
    process.env.OPENAI_API_KEY = 'sk-test';
    vi.doMock('../services/inventory', () => ({ cachedCars: vi.fn(async () => []) }));
    vi.doMock('../db', () => ({ db: { leads: { add: vi.fn(async () => ({ id: 1 })) } } }));
    vi.doMock('../db/whatsapp-conversations', () => ({
      whatsappConversations: { get: vi.fn(async () => ({ id: 8, customerId: null, customerPhone: '+250700000000' })), setHandlingMode: vi.fn(async () => ({})) },
      whatsappConversationNotes: { add: vi.fn(async () => ({})) },
    }));
    vi.doMock('../lib/whatsapp-broadcast', () => ({ publishWhatsAppInboxEvent: vi.fn(async () => undefined) }));
    vi.doMock('../db/customers', () => ({ customers: { findByWhatsAppPhone: vi.fn(async () => null), get: vi.fn(async () => null), list: vi.fn(async () => []), update: vi.fn(async () => null) } }));
    vi.doMock('../db/contracts', () => ({ contracts: { list: vi.fn(async () => { throw new Error('should not be called'); }) }, contractInstallments: { list: vi.fn() }, contractPayments: { list: vi.fn() }, contractReversals: { listByPayment: vi.fn() }, effectivePaymentAmount: vi.fn() }));
    vi.doMock('../db/broker-applications', () => ({ brokerApplications: { findPendingByPhone: vi.fn(async () => null), hasApprovedBroker: vi.fn(async () => false) } }));
    vi.doMock('../db/work', () => ({ work: { createTask: vi.fn() } }));
    const aiAgent = await import('../services/ai-agent.js');
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => ({ text: JSON.stringify(await opts.runTool('get_my_contract_summary', {})), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } }));
    const { agentReply } = await import('../services/agent.js');
    const parsed = JSON.parse(await agentReply([{ role: 'user', content: 'contract yanjye?' }], { channel: 'web' }));
    expect(parsed.found).toBe(false);
  });
});

describe('Commission calculation (business rule)', () => {
  it('applies 20% showroom share then 10% referrer reward on retained net', async () => {
    const { calculateCommission } = await import('../services/commission.js');
    expect(calculateCommission(1000000)).toEqual({
      grossCommissionRwf: 1000000,
      showroomPartnerSharePercent: 20,
      showroomPartnerShareRwf: 200000,
      derrickRetainedAfterShowroomRwf: 800000,
      referrerRewardPercentOfRetained: 10,
      referrerRewardRwf: 80000,
      derrickNetRwf: 720000,
      currency: 'RWF',
    });
  });
});

describe('Stage 3 sales intelligence (controlled)', () => {
  const originalKey = process.env.OPENAI_API_KEY;
  const originalModel = process.env.AI_MODEL;
  beforeEach(() => { process.env.OPENAI_API_KEY = 'sk-test'; process.env.AI_MODEL = 'gpt-4o'; });
  afterEach(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = originalModel;
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('prompt includes sales-intelligence guardrails (intent, qualification, no fake commitment/closing)', async () => {
    const { buildSystemPrompt } = await import('../services/ai-agent.js');
    const prompt = buildSystemPrompt({
      cars: [{ id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available' } as any],
      env: { BUSINESS_NAME: 'DERRICK Motors' },
      channel: 'whatsapp',
      knownContext: 'Linked customer: Jean Claude | Interest: BYD Dolphin | Budget: 10000000-16000000 RWF',
    });
    expect(prompt).toContain('Detect intent from context');
    expect(prompt).toContain('Qualified opportunity');
    expect(prompt).toContain('Never fabricate a customer commitment');
    expect(prompt).toContain('Never mark a deal as closed without verified evidence');
    expect(prompt).toContain('continue naturally from what is already known');
    expect(prompt).toContain('Known context for this same contact');
    expect(prompt).toContain('Jean Claude');
    expect(prompt).toContain('No pressure, no spam, no robotic scripts');
  });

  it('supports a Kinyarwanda sales journey: search, financing, profile update, lead capture', async () => {
    vi.resetModules();
    process.env.OPENAI_API_KEY = 'sk-test';
    const cars = [{ id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available', category: 'hatchback', fuel: 'electric' }];
    const leadAdd = vi.fn(async (lead: any) => ({ id: 10, ...lead }));
    const customerUpdate = vi.fn(async (_id: number, patch: any) => ({ id: 55, name: 'Jean Claude', ...patch }));
    vi.doMock('../services/inventory', () => ({ cachedCars: vi.fn(async () => cars) }));
    vi.doMock('../db', () => ({ db: { leads: { add: leadAdd } } }));
    vi.doMock('../db/whatsapp-conversations', () => ({ whatsappConversations: { get: vi.fn(async () => ({ id: 7, customerId: 55 })), setHandlingMode: vi.fn(async () => ({})) }, whatsappConversationNotes: { add: vi.fn(async () => ({})) } }));
    vi.doMock('../lib/whatsapp-broadcast', () => ({ publishWhatsAppInboxEvent: vi.fn(async () => undefined) }));
    vi.doMock('../db/customers', () => ({ customers: { findByWhatsAppPhone: vi.fn(async () => ({ id: 55 })), get: vi.fn(async () => ({ id: 55, name: 'Jean Claude', phone: '+250788111222', whatsapp: '+250788111222', status: 'active', notes: '' })), list: vi.fn(async () => []), update: customerUpdate } }));
    vi.doMock('../db/contracts', () => ({ contracts: { list: vi.fn(async () => []) }, contractInstallments: { list: vi.fn(async () => []) }, contractPayments: { list: vi.fn(async () => []) }, contractReversals: { listByPayment: vi.fn(async () => []) }, effectivePaymentAmount: vi.fn(async () => 0) }));
    vi.doMock('../db/broker-applications', () => ({ brokerApplications: { findPendingByPhone: vi.fn(async () => null), hasApprovedBroker: vi.fn(async () => false) } }));
    vi.doMock('../db/work', () => ({ work: { createTask: vi.fn(async () => ({})) } }));
    vi.doMock('../db/vehicle-requests', () => ({ vehicleRequests: { list: vi.fn(async () => []) } }));

    const aiAgent = await import('../services/ai-agent.js');
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const search = await opts.runTool('search_cars', { query: 'Dolphin', maxPrice: 16000000 });
      const finance = await opts.runTool('get_financing_options', { carId: 1 });
      const profile = await opts.runTool('update_my_customer_profile', { vehicleInterest: 'BYD Dolphin', budgetMax: 16000000, notes: 'Ushaka kwishyura buhoro buhoro, ashobora gutanga deposit, timeline: uku kwezi' });
      const lead = await opts.runTool('save_lead', { name: 'Jean Claude', phone: '+250788111222', interest: 'Ready-to-buy prospect: BYD Dolphin, 16M budget, installments' });
      return { text: JSON.stringify({ searchCount: search.count, financeFound: finance.found, profileOk: profile.ok, leadOk: lead.ok }), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });

    const { agentReply } = await import('../services/agent.js');
    const reply = await agentReply([
      { role: 'user', content: 'Mwiriwe' },
      { role: 'assistant', content: 'Muraho neza! Murashaka imodoka imeze ite?' },
      { role: 'user', content: 'Ndashaka BYD Dolphin, budget ni 16,000,000 RWF, nshobora gutanga deposit uku kwezi. Mumbwire uko nayishyura buhoro buhoro.' },
    ], { channel: 'whatsapp', senderPhone: '+250788111222', conversationId: 7 });
    const parsed = JSON.parse(reply);
    expect(parsed.searchCount).toBe(1);
    expect(parsed.financeFound).toBe(true);
    expect(parsed.profileOk).toBe(true);
    expect(parsed.leadOk).toBe(true);
    expect(customerUpdate).toHaveBeenCalled();
    expect(leadAdd).toHaveBeenCalled();
  });

  it('handles mixed-language interrupted conversation with context and no repeated-greeting instruction', async () => {
    vi.resetModules();
    process.env.OPENAI_API_KEY = 'sk-test';
    const cars = [{ id: 1, name: 'BYD Dolphin', price: 15000000, year: 2023, status: 'available' }];
    vi.doMock('../services/inventory', () => ({ cachedCars: vi.fn(async () => cars) }));
    vi.doMock('../db', () => ({ db: { leads: { add: vi.fn(async () => ({ id: 1 })) } } }));
    vi.doMock('../db/whatsapp-conversations', () => ({ whatsappConversations: { get: vi.fn(async () => ({ id: 7, customerId: 55 })), setHandlingMode: vi.fn(async () => ({})) }, whatsappConversationNotes: { add: vi.fn(async () => ({})) } }));
    vi.doMock('../lib/whatsapp-broadcast', () => ({ publishWhatsAppInboxEvent: vi.fn(async () => undefined) }));
    vi.doMock('../db/customers', () => ({ customers: { findByWhatsAppPhone: vi.fn(async () => ({ id: 55 })), get: vi.fn(async () => ({ id: 55, name: 'Jean Claude', phone: '+250788111222', whatsapp: '+250788111222', status: 'active', vehicleInterest: 'BYD Dolphin', budgetMax: 16000000, notes: '' })), list: vi.fn(async () => []), update: vi.fn(async () => ({})) } }));
    vi.doMock('../db/contracts', () => ({ contracts: { list: vi.fn(async () => []) }, contractInstallments: { list: vi.fn(async () => []) }, contractPayments: { list: vi.fn(async () => []) }, contractReversals: { listByPayment: vi.fn(async () => []) }, effectivePaymentAmount: vi.fn(async () => 0) }));
    vi.doMock('../db/broker-applications', () => ({ brokerApplications: { findPendingByPhone: vi.fn(async () => null), hasApprovedBroker: vi.fn(async () => false) } }));
    vi.doMock('../db/work', () => ({ work: { createTask: vi.fn(async () => ({})) } }));
    vi.doMock('../db/vehicle-requests', () => ({ vehicleRequests: { list: vi.fn(async () => []) } }));

    const aiAgent = await import('../services/ai-agent.js');
    let seenPrompt = '';
    let seenMessages: any[] = [];
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      seenPrompt = opts.systemPrompt;
      seenMessages = opts.messages;
      return { text: 'Ok, dukomeze kuri BYD Dolphin. Budget yawe ni 16M RWF, right? Ushaka cash cyangwa installments?', meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });

    const { agentReply } = await import('../services/agent.js');
    const reply = await agentReply([
      { role: 'user', content: 'Mwiriwe, ndashaka BYD Dolphin' },
      { role: 'assistant', content: 'Muraho! Budget yawe ingana iki?' },
      { role: 'user', content: 'Sorry I got busy. Ngarutse. budget ni 16M. can we continue?' },
    ], { channel: 'whatsapp', senderPhone: '+250788111222', conversationId: 7 });

    expect(seenPrompt).toContain('continue naturally from what is already known');
    expect(seenPrompt).toContain('Known context for this same contact');
    expect(seenPrompt).toContain('BYD Dolphin');
    expect(seenMessages.some((m: any) => String(m.content).includes('Ngarutse'))).toBe(true);
    expect(reply.toLowerCase()).toContain('dolphin');
  });

  it('human handover path remains available and no close-deal tool is exposed', async () => {
    vi.resetModules();
    process.env.OPENAI_API_KEY = 'sk-test';
    vi.doMock('../services/inventory', () => ({ cachedCars: vi.fn(async () => []) }));
    vi.doMock('../db', () => ({ db: { leads: { add: vi.fn(async () => ({ id: 1 })) } } }));
    const notes: any[] = [];
    vi.doMock('../db/whatsapp-conversations', () => ({ whatsappConversations: { get: vi.fn(async () => ({ id: 7, customerId: 55 })), setHandlingMode: vi.fn(async () => ({ id: 7, handlingMode: 'human' })) }, whatsappConversationNotes: { add: vi.fn(async (n: any) => { notes.push(n); return n; }) } }));
    vi.doMock('../lib/whatsapp-broadcast', () => ({ publishWhatsAppInboxEvent: vi.fn(async () => undefined) }));
    vi.doMock('../db/customers', () => ({ customers: { findByWhatsAppPhone: vi.fn(async () => ({ id: 55 })), get: vi.fn(async () => ({ id: 55, name: 'Jean Claude', status: 'active', notes: '' })), list: vi.fn(async () => []), update: vi.fn(async () => ({})) } }));
    vi.doMock('../db/contracts', () => ({ contracts: { list: vi.fn(async () => []) }, contractInstallments: { list: vi.fn(async () => []) }, contractPayments: { list: vi.fn(async () => []) }, contractReversals: { listByPayment: vi.fn(async () => []) }, effectivePaymentAmount: vi.fn(async () => 0) }));
    vi.doMock('../db/broker-applications', () => ({ brokerApplications: { findPendingByPhone: vi.fn(async () => null), hasApprovedBroker: vi.fn(async () => false) } }));
    vi.doMock('../db/work', () => ({ work: { createTask: vi.fn(async () => ({})) } }));
    vi.doMock('../db/vehicle-requests', () => ({ vehicleRequests: { list: vi.fn(async () => []) } }));

    const aiAgent = await import('../services/ai-agent.js');
    vi.spyOn(aiAgent, 'completeWithToolsDetailed').mockImplementation(async (opts: any) => {
      const names = opts.tools.map((t: any) => t.name);
      const escalated = await opts.runTool('escalate_to_human', { reason: 'Reservation confirmation requested', summary: 'Customer wants to reserve/pay deposit now; needs human confirmation.' });
      return { text: JSON.stringify({ names, escalated }), meta: { model:'test', latencyMs:1, promptTokens:1, completionTokens:1, totalTokens:2, toolCalls:[], toolCallCount:0, iterations:1, finishReason:'stop' } };
    });
    const { agentReply } = await import('../services/agent.js');
    const parsed = JSON.parse(await agentReply([{ role: 'user', content: 'Ndashaka kuyifata ubu, ndakora reservation. Mwemeze ko yamaze gufatwa.' }], { channel: 'whatsapp', senderPhone: '+250788111222', conversationId: 7 }));
    expect(parsed.names).not.toContain('close_deal');
    expect(parsed.names).not.toContain('mark_sale_completed');
    expect(parsed.names).not.toContain('confirm_reservation');
    expect(parsed.escalated.ok).toBe(true);
    expect(notes[0].body).toContain('Reservation confirmation requested');
  });
});
