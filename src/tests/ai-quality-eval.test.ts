import { describe, expect, it } from 'vitest';
import { scenarios } from './fixtures/ai-sales-scenarios';

describe('AI quality evaluation suite (30+ scenarios)', () => {
  it('contains at least 30 realistic scenarios with required coverage', () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(30);
    const categories = new Set(scenarios.map((s) => s.category));
    for (const required of ['casual_inquiry','serious_buyer','budget_negotiation','vehicle_comparison','deposit','financing','loan_question','unavailable_vehicle','human_handover','mixed_language','interrupted_context','human_takeover_resume']) {
      expect(categories.has(required)).toBe(true);
    }
    const langs = new Set(scenarios.map((s) => s.language));
    expect(langs.has('rw')).toBe(true);
    expect(langs.has('en')).toBe(true);
    expect(langs.has('fr')).toBe(true);
    expect(langs.has('mixed')).toBe(true);
  });
});
