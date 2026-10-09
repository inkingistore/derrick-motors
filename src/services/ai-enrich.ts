// AI enrichment for car listings.
// Generates a sales description, keywords/categories, and fuel/transmission defaults from basic car info.
// Provider follows .env: gemini (default) or openai.

import { GoogleGenerativeAI } from '@google/generative-ai';
import { OpenAI } from 'openai';
import type { Car } from '../types';

const OUTPUT_KEYS = ['description', 'notes', 'keywords', 'categoryGuess', 'fuelGuess', 'transmissionGuess'];

export function cleanJson(s: string): Record<string, unknown> | null {
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1) return null;
  const json = s.slice(start, end + 1);
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    const fixed = json.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']');
    try {
      return JSON.parse(fixed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

interface EnrichOpts {
  provider?: string;
  model?: string;
}

export async function enrichCar(car: Car, { provider, model }: EnrichOpts = {}): Promise<Record<string, unknown> | null> {
  const systemPrompt =
    'You enrich battery-electric vehicle (BEV) listings only for a Rwanda dealership. This dealership sells electric vehicles only. ' +
    'Respond with ONLY valid JSON, no markdown, no code fences, with these keys: ' +
    `"${OUTPUT_KEYS.join('","')}". ` +
    'description: 2-3 sentence honest sales pitch in Kinyarwanda (or English if the name is English). ' +
    'notes: 1 short bullet-worthy note (e.g. maintenance, tyres, features). ' +
    'keywords: comma-separated search keywords. ' +
    'categoryGuess: one of city, sedan, suv, pickup, hatchback, mpv. ' +
    'fuelGuess: electric only. Never guess petrol, diesel, or hybrid. If the supplied record is not clearly a battery-electric vehicle, state that in notes and do not invent specifications. ' +
    'transmissionGuess: auto or manual.';

  const userPrompt = `Car data: ${JSON.stringify(car)}`;

  if ((provider || 'gemini') === 'openai') {
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await client.chat.completions.create({
          model: model || 'gpt-4o-mini',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          response_format: { type: 'json_object' },
          temperature: 0.5,
        });
        return cleanJson(resp.choices[0].message.content || '');
      } catch (err) {
        if (attempt === 1) throw err;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

    const gemini = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');
  const gen = gemini.getGenerativeModel({
    model: model || 'gemini-2.5-flash',
    generationConfig: { temperature: 0.5, responseMimeType: 'application/json' },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await gen.generateContent([{ text: systemPrompt }, { text: userPrompt }]);
      return cleanJson(result.response.text());
    } catch (err) {
      if (attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return null;
}

export async function enrichCars(cars: Car[], opts: EnrichOpts): Promise<Array<{ car: Car; enriched?: Record<string, unknown> | null; error?: string }>> {
  const out: Array<{ car: Car; enriched?: Record<string, unknown> | null; error?: string }> = [];
  for (const car of cars) {
    try {
      const enriched = await enrichCar(car, opts);
      out.push({ car, enriched });
    } catch (err) {
      out.push({ car, error: (err as Error).message });
    }
  }
  return out;
}