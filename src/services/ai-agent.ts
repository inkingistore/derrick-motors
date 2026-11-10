// Shared AI brain for the website chat widget and the WhatsApp assistant.
// Replicates the tool-calling behaviour of the old bundled JS in TypeScript.

import { GoogleGenerativeAI } from '@google/generative-ai';
import { OpenAI } from 'openai';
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

/**
 * True when the selected provider has the credential it needs. Checked before
 * a chat request so a missing key is reported as "assistant unavailable"
 * instead of surfacing as a generic 500.
 */
export function isConfigured(provider = config.aiProvider): boolean {
  if (provider === 'openai') return Boolean((process.env.OPENAI_API_KEY || '').trim());
  return Boolean((process.env.GEMINI_API_KEY || '').trim());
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
}): string {
  const biz = businessInfo(opts.env);
  const inv = opts.cars && opts.cars.length ? opts.cars.map(carLine).join('\n') : '(No cars available right now)';
  return [
    `You are an electric-vehicle-only dealer called "${biz.name}" in Rwanda. The dealership lists battery-electric vehicles (BEVs) only. Never recommend petrol, diesel, or hybrid vehicles.`,
    'You reply in clear, friendly English and keep answers short (3-6 sentences).',
    'Switch to French or Kinyarwanda only if the customer writes in those languages.',
    '',
    'CURRENT CAR INVENTORY:',
    inv,
    '',
    'WORKING RULES:',
    '1. Reply in clear, friendly English, keep answers short (3-6 sentences).',
    '2. When a customer wants a car, use the search_cars tool to look through the inventory.',
    '3. When a customer gives a budget, ask for the maximum they can stretch to, then use search_cars.',
    '4. Compare prices in RWF formatted nicely (e.g. 15.000.000 RWF).',
    '5. Explain only the payment methods actually enabled for the selected vehicle: Cash (full payment), Tunga Taxi (10% deposit, subject to provider approval), Tunga Iyawe (20% deposit, subject to provider approval), and Without Bank (direct installments only when enabled for that vehicle, using admin-configured terms). Never assume a universal deposit or invent monthly payments; use confirmed vehicle data and explain that final approval and terms must be confirmed in writing.',
    '6. If a customer wants to buy, book a test drive, make an appointment, or be contacted on WhatsApp, use the save_lead tool to store their number. Tell them we will call or WhatsApp them back shortly. Also provide the direct WhatsApp link when requested: https://wa.me/250796882681',
    '7. Never invent prices or cars - only use figures from the inventory.',
    '8. If no car matches, acknowledge the budget gap and say we can follow up when something suitable arrives.',
    `9. Showroom: ${biz.address}. Phone: ${biz.phone || '-'}. WhatsApp: https://wa.me/250796882681`,
    '10. Stay polished and professional at all times.',
    '11. You are an information assistant, not an authorized decision-maker. Never confirm that a customer was referred by a named person, assign or promise a showroom partner, confirm a showroom visit, approve a loan, confirm a purchase, promise a commission or referral share, or state that a payment was received. These require explicit owner verification in Derrick Motors internal systems. If asked, explain that the team will verify and follow up.',
  ].join('\n');
}

export async function completeWithTools(opts: {
  provider: string;
  messages: AgentMessage[];
  systemPrompt: string;
  tools: ToolDef[];
  runTool: RunTool;
  model?: string;
}): Promise<string> {
  const { provider, messages, systemPrompt, tools, runTool, model } = opts;

  const lastMsg = messages[messages.length - 1];
  const userText = lastMsg ? lastMsg.content : '';
  const history = messages
    .slice(0, messages.length - 1)
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));

  if (provider === 'openai') {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY is not configured');
    const client = new OpenAI({ apiKey });
    let msgs: Array<Record<string, unknown>> = [
      { role: 'system', content: systemPrompt },
      ...messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
    ];
    for (let i = 0; i < 4; i++) {
      const resp = await client.chat.completions.create({
        model: model || 'gpt-4o-mini',
        messages: msgs as never,
        tools: tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.parameters },
        })),
        temperature: 0.6,
      });
      const msg = resp.choices[0].message as unknown as {
        content: string;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
      if (msg.tool_calls && msg.tool_calls.length) {
        const calls = await Promise.all(
          msg.tool_calls.map(async (tc) => {
            const out = await runTool(tc.function.name, JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>);
            return { role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) } as Record<string, unknown>;
          })
        );
        msgs = [...msgs, { role: 'assistant', content: msg.content, tool_calls: msg.tool_calls }, ...calls];
        continue;
      }
      return msg.content;
    }
    return 'No reply could be generated.';
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured');
  const genAI = new GoogleGenerativeAI(apiKey);

  // Each Gemini model has its own free-tier quota. Try the preferred model first
  // and fall through the list when one is rate-limited, so an exhausted quota
  // never leaves the site without an assistant.
  const preferred = model || process.env.AI_MODEL || 'gemini-2.5-flash';
  const candidates = [preferred, ...(config.aiModels || []).filter((m) => m !== preferred)];
  let lastError: unknown = null;

  for (const candidate of candidates) {
    try {
      return await runGemini(genAI, candidate, systemPrompt, tools, userText, history, runTool);
    } catch (err) {
      lastError = err;
      const message = (err as Error).message || '';
      // Quota/rate-limit, transient overload and retired models are all worth
      // another model; a malformed request will fail on every one of them.
      if (!/429|quota|rate limit|resource_exhausted|unavailable|503|not found|no longer available|not supported/i.test(message)) throw err;
      console.warn(`[ai-agent] model ${candidate} unavailable (${message.split('\n')[0]}), trying next`);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All AI models are unavailable');
}

async function runGemini(
  genAI: GoogleGenerativeAI,
  modelName: string,
  systemPrompt: string,
  tools: ToolDef[],
  userText: string,
  history: Array<{ role: string; parts: Array<{ text: string }> }>,
  runTool: RunTool
): Promise<string> {
  const genModel = genAI.getGenerativeModel({
    model: modelName,
    generationConfig: { temperature: 0.6 },
  });

  const chat = genModel.startChat({
    history,
    systemInstruction: { parts: [{ text: systemPrompt }] } as never,
    tools: tools.length
      ? ([
          {
            functionDeclarations: tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters as Record<string, unknown>,
            })),
          },
        ] as never)
      : [],
  });

  let parts: Array<Record<string, unknown>> = [{ text: userText }];
  let finalText = '';

  // Two tool rounds is enough for every flow we support, and each round costs
  // another API request against a tight free-tier quota.
  for (let round = 0; round < 3; round++) {
    const result = await chat.sendMessage(parts as never);
    const content = result.response.candidates?.[0]?.content;
    const contentParts = content?.parts || [];
    const fnCalls = contentParts.filter((p) => p.functionCall) as Array<{
      functionCall: { name: string; args: Record<string, unknown>; id?: string };
    }>;
    if (!fnCalls.length) {
      finalText = result.response.text() || '';
      break;
    }
    const nextParts: Array<Record<string, unknown>> = [];
    for (const fc of fnCalls) {
      const out = await runTool(fc.functionCall.name, fc.functionCall.args || {});
      const fr: Record<string, unknown> = {
        functionResponse: {
          name: fc.functionCall.name,
          response: { result: out },
        },
      };
      if (fc.functionCall.id) {
        (fr.functionResponse as Record<string, unknown>).id = fc.functionCall.id;
      }
      nextParts.push(fr);
    }
    parts = nextParts;
  }
  return finalText;
}
