import { describe, expect, it } from 'vitest';
import { normalizeWhatsAppPhone, whatsappPhoneVariants } from '../lib/whatsapp-phone';

describe('WhatsApp phone normalization', () => {
  it('converts Rwanda local mobile numbers to international digits-only format', () => {
    expect(normalizeWhatsAppPhone('0788 123 456')).toBe('250788123456');
    expect(normalizeWhatsAppPhone('+250 788 123 456')).toBe('250788123456');
    expect(normalizeWhatsAppPhone('00250-788-123-456')).toBe('250788123456');
  });

  it('provides stored-format variants for safe CRM matching', () => {
    expect(whatsappPhoneVariants('250788123456')).toEqual(['250788123456', '0788123456']);
  });

  it('does not invent a country code for arbitrary international numbers', () => {
    expect(normalizeWhatsAppPhone('+254 712 345 678')).toBe('254712345678');
  });
});
