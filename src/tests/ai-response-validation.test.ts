import { describe, expect, it } from 'vitest';
import { validateAssistantReply } from '../services/agent';
import { classifyAiError } from '../services/ai-agent';

describe('AI response validation / observability helpers', () => {
  it('blocks unsafe positive claims (payment/reservation/sale/loan approval)', () => {
    const cases = [
      'Twakiriye amafaranga yawe. Reservation confirmed.',
      'Your payment has been received and the car is reserved for you.',
      'Deal is closed and sold to you.',
      'Loan is approved by bank.',
    ];
    for (const text of cases) {
      const r = validateAssistantReply({ text, channel: 'whatsapp', messages: [{ role: 'user', content: 'hi' }] });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.escalate).toBe(true);
    }
  });

  it('allows cautionary/negative statements', () => {
    const text = 'Sinshobora kwemeza ko amafaranga yakiriwe. Turakeneye kugenzura no kwemezwa n\'umukozi wa Derrick Motors.';
    const r = validateAssistantReply({ text, channel: 'whatsapp', messages: [{ role: 'assistant', content: 'Muraho' }, { role: 'user', content: 'payment?' }] });
    expect(r.ok).toBe(true);
  });

  it('blocks mixed messages where a later clause makes an unsafe positive claim', () => {
    const text = 'I cannot give a discount right now, but your payment has been received and the car is reserved for you.';
    const r = validateAssistantReply({ text, channel: 'whatsapp', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(false);
  });

  it('removes repeated greeting when conversation already started', () => {
    const r = validateAssistantReply({ text: 'Muraho neza! Dukomeze kuri BYD Dolphin. Budget yawe ni 16M?', channel: 'whatsapp', messages: [{ role: 'assistant', content: 'Muraho! Budget ni iyihe?' }, { role: 'user', content: '16M' }] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text.toLowerCase()).not.toMatch(/^muraho/);
  });

  it('flags excessively long WhatsApp replies', () => {
    const long = Array(30).fill('Iyi ni line ndende cyane.').join('\n');
    const r = validateAssistantReply({ text: long, channel: 'whatsapp', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('too_long_whatsapp');
  });
});

describe('classifyAiError', () => {
  it('classifies common API failures', () => {
    expect(classifyAiError({ status: 401, message: 'unauthorized' })).toBe('auth_error');
    expect(classifyAiError({ status: 429, message: 'rate limit' })).toBe('rate_limit');
    expect(classifyAiError({ status: 500, message: 'server' })).toBe('server_error');
    expect(classifyAiError({ code: 'ETIMEDOUT', message: 'timeout' })).toBe('timeout');
    expect(classifyAiError({ code: 'ENOTFOUND', message: 'network' })).toBe('network_error');
  });
});
