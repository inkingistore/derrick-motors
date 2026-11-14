/**
 * Normalizes WhatsApp recipient numbers to the digits-only international form
 * expected by Meta Cloud API. Rwanda local mobile numbers (07XXXXXXXX) are
 * converted to 2507XXXXXXXX; explicit international numbers keep their country
 * code. This deliberately does not guess a country for arbitrary local numbers.
 */
export function normalizeWhatsAppPhone(value: unknown): string {
  let digits = String(value ?? '').trim().replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('0')) digits = `250${digits.slice(1)}`;
  return digits;
}

/** Digits-only stored forms for matching Meta's `from` to CRM data. */
export function whatsappPhoneVariants(value: unknown): string[] {
  const normalized = normalizeWhatsAppPhone(value);
  if (!normalized) return [];
  const variants = new Set<string>([normalized]);
  if (normalized.startsWith('250') && normalized.length === 12 && normalized[3] === '7') {
    variants.add(`0${normalized.slice(3)}`);
  }
  return [...variants];
}

/**
 * SQL expression that renders a stored phone column as digits only.
 *
 * Inbound rows can arrive as `+250...`, `250...` or with spaces/dashes, while
 * `whatsappPhoneVariants()` returns digits. Comparing the compacted column to
 * those variants keeps the 24-hour-window lookup correct for both forms.
 */
export function compactPhoneSql(column = 'phone'): string {
  return `replace(replace(replace(replace(replace(replace(coalesce(${column},''),'+',''),' ',''),'-',''),'(',''),')',''),'.','')`;
}

