// Shared AI brain (website chat widget + WhatsApp assistant).

import * as aiAgent from './ai-agent';
import { db } from '../db';
import { cachedCars } from './inventory';
import type { AgentMessage, ToolDef } from './ai-agent';
import { config } from '../config';
import type { Car } from '../types';

export interface AgentReplyOpts {
  senderPhone?: string;
}

const TOOLS: ToolDef[] = [
  {
    name: 'search_cars',
    description: 'Search available cars by name, brand, category (city/sedan/suv/pickup/hatchback/mpv), budget (min/max price in RWF), year, fuel.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free text query' },
        minPrice: { type: 'number', description: 'Minimum price RWF' },
        maxPrice: { type: 'number', description: 'Maximum price RWF' },
      },
    },
  },
  {
    name: 'loan_plan',
    description: 'Calculate an installment (ideni) payment plan for a car price.',
    parameters: {
      type: 'object',
      properties: { price: { type: 'number', description: 'Selling price in RWF' } },
      required: ['price'],
    },
  },
  {
    name: 'save_lead',
    description: 'Save a customer lead when they ask to be contacted, booked for a test drive, or share their phone.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        phone: { type: 'string' },
        interest: { type: 'string' },
      },
    },
  },
];

export async function agentReply(messages: AgentMessage[], opts: AgentReplyOpts = {}): Promise<string> {
  const cars = await cachedCars();
  const systemPrompt = aiAgent.buildSystemPrompt({ cars, env: process.env });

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
        return {
          count: results.length,
          cars: results.map((c) => ({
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
            notes: c.notes,
          })),
        };
      }
      case 'loan_plan': {
        const price = toNum(args.price);
        const downPct = Number(process.env.DOWN_PAYMENT_PERCENT || 30);
        const minM = Number(process.env.LOAN_MONTHS_MIN || 3);
        const maxM = Number(process.env.LOAN_MONTHS_MAX || 6);
        const down = Math.round(price * (downPct / 100));
        const base = price - down;
        const months: Array<{ months: number; total: number; monthly: number }> = [];
        for (let m = minM; m <= maxM; m++) {
          months.push({ months: m, total: base, monthly: Math.round(base / m) });
        }
        return { price, downPayment: down, cash: price, options: months };
      }
      case 'save_lead': {
        const phone = String(args.phone || '').trim() || String(opts.senderPhone || '').trim();
        const lead = await db.leads.add({
          name: String(args.name || ''),
          phone,
          interest: String(args.interest || ''),
          at: new Date().toISOString(),
        });
        console.log('\n=== NEW LEAD ===');
        console.log(JSON.stringify(lead, null, 2));
        console.log('================\n');
        return { ok: true, message: 'Customer saved. We will call them shortly.' };
      }
      default:
        return { ok: false, error: 'Unknown tool' };
    }
  }

  return aiAgent.completeWithTools({
    provider: config.aiProvider,
    messages,
    systemPrompt,
    tools: TOOLS,
    runTool,
  });
}

function toNum(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}