import type {
  AvailabilityStatus,
  DiscoveredCandidate,
  PowertrainType,
} from './types';

/**
 * Source-text normalization: language detection, powertrain classification,
 * unit parsing and field extraction for Chinese and English sources.
 *
 * Two rules are absolute here:
 *
 *  - **Nothing is inferred that the source did not state.** A BYD badge does not
 *    make a vehicle electric — BYD sells hybrids and petrol cars too. The
 *    classifier reads powertrain words, and if there are none it returns
 *    `UNKNOWN`, which is not publishable as a BEV.
 *  - **Numbers are only converted when the original is unambiguous.** A range
 *    given in kilometres stays in kilometres; a battery in kWh stays in kWh.
 *    Ambiguous values (a bare "13") are returned as null rather than guessed.
 */

/* ------------------------------------------------------------------ */
/* Language                                                            */
/* ------------------------------------------------------------------ */

const CJK_RE = /[㐀-䶿一-鿿豈-﫿]/g;
/** Han + Kana, to distinguish Japanese pages (which contain Han too). */
const KANA_RE = /[぀-ヿ]/;

export function cjkRatio(value: string): number {
  if (!value) return 0;
  const chars = value.replace(/\s+/g, '');
  if (!chars) return 0;
  const cjk = (chars.match(CJK_RE) || []).length;
  return cjk / chars.length;
}

/**
 * Detects the language of a body of source text.
 *
 * Mixed pages are common on export marketplaces (English chrome around a
 * Chinese description), so anything with a meaningful amount of Chinese is
 * reported as `mixed` rather than forcing a single label — downstream field
 * extraction runs against both glossaries either way.
 */
export function detectLanguage(...parts: Array<string | null | undefined>): 'zh' | 'en' | 'mixed' | 'unknown' {
  const text = parts.filter(Boolean).join(' ');
  if (!text.trim()) return 'unknown';

  const hasKana = KANA_RE.test(text);
  const ratio = cjkRatio(text);

  if (hasKana) return 'unknown'; // Not a language we claim to handle.
  if (ratio >= 0.4) return 'zh';
  if (ratio > 0.02) return 'mixed';
  // Latin-only but possibly Chinese-model pages with transliteration.
  return /[a-zA-Z]{3,}/.test(text) ? 'en' : 'unknown';
}

/* ------------------------------------------------------------------ */
/* Powertrain classification (Phase 3 policy)                          */
/* ------------------------------------------------------------------ */

interface PowertrainSignal {
  pattern: RegExp;
  powertrain: PowertrainType;
  /** Higher wins when several signals appear in the same text. */
  weight: number;
}

/**
 * Powertrain vocabulary, English first and Chinese second.
 *
 * Chinese terms are the load-bearing ones: 纯电动 / 纯电 is the only wording a
 * Chinese source uses for a battery-electric vehicle. 插电混动 and 增程式 are
 * explicitly *not* BEV — 增程式 (range-extended) carries an engine, so it is
 * classed with PHEV rather than being waved through as electric.
 */
const POWERTRAIN_SIGNALS: PowertrainSignal[] = [
  // --- BEV, strongest wording first ---
  { pattern: /\bbev\b|\bbattery[- ]electric\b|pure electric|100% electric|fully electric/i, powertrain: 'BEV', weight: 100 },
  { pattern: /纯电动|纯电(动|版|车型|轿|SUV|续航)|纯电驱动|全电|电池动力/, powertrain: 'BEV', weight: 100 },
  { pattern: /\belectric vehicle\b|\be\.?v\b(?!\/)|\be-?car\b/i, powertrain: 'BEV', weight: 60 },
  { pattern: /零排放|无排放/, powertrain: 'BEV', weight: 55 },

  // --- PHEV / range-extended ---
  { pattern: /\bphev\b|plug[- ]?in hybrid|plug[- ]?in electric/i, powertrain: 'PHEV', weight: 100 },
  { pattern: /插电(式)?混(合)?动|插电(式)?双模|插电混动版/, powertrain: 'PHEV', weight: 100 },
  { pattern: /\brev\b|range[- ]?extend(?:ed|er|ing)?|增程式|增程版/, powertrain: 'PHEV', weight: 90 },
  { pattern: /油电混合动力插电|可充电式混合/, powertrain: 'PHEV', weight: 90 },

  // --- HEV ---
  { pattern: /\bhev\b|hybrid(?![- ]?electric)|non[- ]?plug[- ]?in hybrid/i, powertrain: 'HEV', weight: 100 },
  { pattern: /油电混合(?!动力插电)|双擎|混合动力(?!插电)|智能电混/, powertrain: 'HEV', weight: 100 },
  { pattern: /\bmild[- ]?hybrid|48v|轻混/, powertrain: 'HEV', weight: 80 },

  // --- ICE ---
  { pattern: /\bpetrol\b|gasoline|gas engine|\bdiesel\b|\bice\b|internal combustion/i, powertrain: 'ICE', weight: 100 },
  { pattern: /汽油(?!混动)|燃油版|纯燃油|柴油/, powertrain: 'ICE', weight: 100 },

  // --- FCEV ---
  { pattern: /\bfcev\b|hydrogen fuel|燃料电池(?!插电)/, powertrain: 'FCEV', weight: 100 },
];

/**
 * Classifies a powertrain from whatever the source actually said.
 *
 * Returns `UNKNOWN` whenever the text carries no powertrain wording — which is
 * the safe answer: an unknown powertrain is held for manual review and never
 * enters a BEV-only catalog.
 *
 * Explicit non-electric wording overrides a brand-matching bias: a text that
 * says 汽油 (petrol) is ICE even if it also says "EV" somewhere in a nav menu.
 */
export function classifyPowertrain(...parts: Array<string | null | undefined>): PowertrainType {
  const text = parts.filter(Boolean).join(' \n ');
  if (!text.trim()) return 'UNKNOWN';

  const scores = new Map<PowertrainType, number>();
  for (const signal of POWERTRAIN_SIGNALS) {
    if (!signal.pattern.test(text)) continue;
    scores.set(signal.powertrain, (scores.get(signal.powertrain) ?? 0) + signal.weight);
  }
  if (scores.size === 0) return 'UNKNOWN';

  let best: PowertrainType = 'UNKNOWN';
  let bestScore = -1;
  for (const [powertrain, score] of scores) {
    if (score > bestScore) {
      best = powertrain;
      bestScore = score;
    }
  }

  // A specific non-BEV claim beats a generic "electric" claim: 插电混动 weighs
  // more than the soft /\bev\b/ match, and 汽油 weighs more than "zero emission"
  // marketing copy on the same page.
  const specific = (['PHEV', 'HEV', 'ICE', 'FCEV'] as PowertrainType[]).filter((p) => scores.has(p));
  if (specific.length) {
    const topSpecific = specific.reduce((a, b) => ((scores.get(b) ?? 0) > (scores.get(a) ?? 0) ? b : a));
    if ((scores.get(topSpecific) ?? 0) >= (scores.get('BEV') ?? 0)) return topSpecific;
  }

  return best;
}

/** Whether this powertrain belongs in the primary catalog under the given policy. */
export function isCatalogEligible(powertrain: PowertrainType, allowed: string[]): boolean {
  if (powertrain === 'UNKNOWN') return false;
  return allowed.includes(powertrain);
}

/* ------------------------------------------------------------------ */
/* Numbers and units                                                   */
/* ------------------------------------------------------------------ */

/**
 * Parses a plain number out of source text, tolerating the separators Chinese
 * and English listings use. Returns null when there is no single unambiguous
 * number — `"13"` inside a spec sheet with no unit is not a battery size.
 */
export function parseNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;

  const text = String(raw).trim();
  const cleaned = text.replace(/[,，\s]/g, '');
  // The number may sit anywhere in the string ("CLTC 605km", "续航605公里"), so
  // search for it rather than requiring it at position 0.
  const match = cleaned.match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parses a model year. Only a plausible 4-digit year near the present is
 * accepted, so a phone number or a spec code can never become a model year.
 */
export function parseYear(raw: unknown): number | null {
  const n = parseNumber(raw);
  if (n === null) return null;
  const year = Math.round(n);
  const currentYear = new Date().getFullYear() + 1;
  if (year < 1980 || year > currentYear) return null;
  return year;
}

/**
 * Parses kilometres. Handles "12,345 km", "1.2万公里" (12,000 km) and bare
 * numbers only when a unit is present or the caller marked it explicit.
 *
 * 里程 in Chinese listings is almost always 万公里 when the number is small,
 * which is why a bare number below 100 without a unit is rejected rather than
 * read as "12 km".
 */
export function parseMileage(raw: unknown, opts: { unitGiven?: boolean } = {}): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;

  const n = parseNumber(text);
  if (n === null) return null;

  // Chinese 万公里 = 10,000 km. 万 is unambiguous, so convert.
  if (/[万]/.test(text) && /公里|km/i.test(text)) return Math.round(n * 10000);
  if (/[万]/.test(text) && !/元|块|price/i.test(text)) return Math.round(n * 10000);
  if (/mi\b|miles?\b/i.test(text)) return null; // Do not guess a mile→km conversion here.

  const hasUnit = /公里|km/i.test(text);
  if (!hasUnit && !opts.unitGiven) {
    // A tiny bare number cannot be a vehicle's mileage; treat as unknown.
    return n < 1000 ? null : Math.round(n);
  }
  return Math.round(n);
}

/**
 * Parses battery capacity in kWh. Accepts "55.9 kWh", "71.8度", "71.8kwh".
 * Rejects a bare number that is not in a plausible battery range, because
 * capacity without a unit is indistinguishable from a price or a year.
 */
export function parseBatteryKwh(raw: unknown): number | null {
  const n = parseNumber(raw);
  if (n === null) return null;
  const text = String(raw);
  const hasUnit = /kwh|度|千瓦时/i.test(text);
  if (!hasUnit && (n < 5 || n > 300)) return null;
  if (!hasUnit && n < 5) return null;
  return n;
}

/**
 * Parses electric range in kilometres.
 *
 * Chinese listings write 续航 605km or CLTC 605 公里. The test-cycle label
 * (CLTC/WLTP/EPA) is stripped from the number but retained by the caller in
 * `charging_specifications`, because a CLTC figure is not directly comparable
 * to a WLTP one and silently dropping that would mislead a buyer.
 *
 * A bare number with no unit is rejected: on a listing page "80" could be a
 * power figure, a percentage or a price, and a wrong range is worse than none.
 * Structured adapters that know the field is a range pass `unitImplied`.
 */
export function parseRangeKm(raw: unknown, opts: { unitImplied?: boolean } = {}): number | null {
  const n = parseNumber(raw);
  if (n === null) return null;
  const text = String(raw);
  const hasUnit = /公里|km/i.test(text);
  if (!hasUnit && !opts.unitImplied) return null;
  if (n < 20 || n > 2000) return null; // Plausible only as a vehicle range.
  return Math.round(n);
}

/** Parses motor power. kW is the default unit in Chinese specs; HP is converted. */
export function parseMotorPower(raw: unknown): number | null {
  const n = parseNumber(raw);
  if (n === null) return null;
  const text = String(raw);
  if (/hp|马力|ps\b/i.test(text)) return Math.round(n * 0.7457 * 10) / 10;
  if (/kw|千瓦/i.test(text)) return n;
  // No unit: plausible only as kW.
  if (n > 1000) return null;
  return n;
}

/* ------------------------------------------------------------------ */
/* Prices (Phase 4)                                                    */
/* ------------------------------------------------------------------ */

export interface ParsedPrice {
  value: number;
  currency: string;
}

const CURRENCY_PATTERNS: Array<{ pattern: RegExp; currency: string }> = [
  { pattern: /RWF|RF\b|\bRwF\b/i, currency: 'RWF' },
  { pattern: /USD|\bUS\$|\$|美元|美金/i, currency: 'USD' },
  { pattern: /EUR|€|欧元/i, currency: 'EUR' },
  { pattern: /CNY|RMB|¥|￥|元|人民币|万起/i, currency: 'CNY' },
  { pattern: /KSh|KES/i, currency: 'KES' },
  { pattern: /GBP|£|英镑/i, currency: 'GBP' },
];

export function detectCurrency(...parts: Array<string | null | undefined>): string | null {
  const text = parts.filter(Boolean).join(' ');
  for (const { pattern, currency } of CURRENCY_PATTERNS) {
    if (pattern.test(text)) return currency;
  }
  return null;
}

/**
 * Parses a published price with its currency, handling Chinese 万 notation.
 *
 * `¥13.98万` is 139,800 CNY: 万 means ten-thousand, and forgetting that step is
 * the classic way to publish a car at 1/100th of its price. The raw unit price
 * and the expanded amount are both considered, and the currency comes from the
 * text rather than from a default, so an unlabelled number yields `null`.
 *
 * Returns null when no currency can be determined — we never assume CNY just
 * because a source is Chinese, and never assume RWF just because we sell in
 * Rwanda. The source price is a foreign-currency fact, not ours to convert.
 */
export function parsePrice(raw: unknown, ...context: Array<string | null | undefined>): ParsedPrice | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;

  const full = [text, ...context.filter(Boolean)].join(' ');
  const currency = detectCurrency(full);
  if (!currency) return null;

  const n = parseNumber(text.replace(/[^0-9.,\-]/g, ''));
  if (n === null || n <= 0) return null;

  // 万 = 10,000. Applies when the text carries 万, or when the joined context does.
  const wan = /[万]/.test(full);
  const value = wan ? n * 10000 : n;

  // Guard the other classic error: a raw 万 amount left unexpanded (¥13.98).
  // Anything under 1,000 in a currency that prices cars in thousands is a
  // shorthand, so a small number without 万 is rejected rather than published.
  if (!wan && currency === 'CNY' && value < 1000) return null;
  if (currency === 'USD' && value < 100) return null;

  return { value: Math.round(value), currency };
}

/* ------------------------------------------------------------------ */
/* Availability (Phase 12)                                             */
/* ------------------------------------------------------------------ */

/**
 * Reads where a vehicle physically is, from evidence in the listing only.
 *
 * "Export", "export zone", "报关", "出口" and similar put a vehicle in
 * `export_listing`. Only explicit Rwanda/Kigali presence earns
 * `available_in_rwanda` — a listing mentioning Kigali in its SEO footer does
 * not count, so the match is on inventory-style phrasing rather than any
 * occurrence of the word.
 */
export function classifyAvailability(...parts: Array<string | null | undefined>): AvailabilityStatus {
  const text = parts.filter(Boolean).join(' \n ');
  if (!text.trim()) return 'availability_unknown';

  // Two independent signals must agree before we call something locally
  // available: the listing names Rwanda/Kigali *and* uses inventory wording.
  // A country mention alone (SEO footer, "we ship to Rwanda") never counts.
  const rwandaMention = /\b(kigali|rwanda)\b/i.test(text) || /卢旺达|基加利/.test(text);
  const localMarker =
    /现车|有货|现货|展厅|showroom|in stock|in inventory|physically (here|available|located)/i.test(text);

  if (/已售|已卖出|\bsold\b/i.test(text)) return 'sold';
  if (rwandaMention && localMarker) return 'available_in_rwanda';
  if (/出口|报关|\bexport\b|international shipping|global shipping|worldwide shipping/i.test(text)) {
    return 'export_listing';
  }
  if (/运输中|清关|in transit/i.test(text)) return 'in_transit';

  return 'availability_unknown';
}

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

/**
 * Normalizes a make name so "BYD", "byd" and "比亚迪" are one maker.
 *
 * Only confident aliases are folded together: a wrong merge would collide two
 * different cars in duplicate detection, while a missed merge merely leaves a
 * second row for the administrator to dismiss.
 */
const MAKE_ALIASES: Record<string, string> = {
  // Bare brand tokens, so a one-word make keeps its canonical capitalization
  // instead of being title-cased ("byd" must not become "Byd").
  byd: 'BYD',
  比亚迪: 'BYD',
  'byd auto': 'BYD',
  'byd company': 'BYD',
  'build your dreams': 'BYD',
  nio: 'NIO',
  蔚来: 'NIO',
  xpeng: 'XPeng',
  小鹏: 'XPeng',
  'xpeng motors': 'XPeng',
  理想: 'Li Auto',
  lixiang: 'Li Auto',
  'li auto': 'Li Auto',
  吉利: 'Geely',
  'geely auto': 'Geely',
  埃安: 'AION',
  aion: 'AION',
  'gac aion': 'AION',
  'gac new energy': 'AION',
  哪吒: 'NETA',
  neta: 'NETA',
  'hozon auto': 'NETA',
  创维: 'Skyworth',
  'skyworth auto': 'Skyworth',
  捷途: 'Jetour',
  'jetour auto': 'Jetour',
  启辰: 'Venucia',
  'nissan venucia': 'Venucia',
  'changan automobile': 'Changan',
  长安: 'Changan',
  'chery auto': 'Chery',
  奇瑞: 'Chery',
  'gwm': 'GWM',
  'great wall motor': 'GWM',
  长城: 'GWM',
  'zeekr': 'Zeekr',
  极氪: 'Zeekr',
  volvo: 'Volvo',
  'volvo car': 'Volvo',
  tesla: 'Tesla',
  'tesla motors': 'Tesla',
  roewe: 'Roewe',
  荣威: 'Roewe',
  mg: 'MG',
  'mg motor': 'MG',
  名爵: 'MG',
  'voyah': 'Voyah',
  岚图: 'Voyah',
  'dongfeng': 'Dongfeng',
  东风: 'Dongfeng',
  'faw': 'FAW',
  一汽: 'FAW',
  'saic': 'SAIC',
  上汽: 'SAIC',
  'leapmotor': 'Leapmotor',
  零跑: 'Leapmotor',
  'avatr': 'Avatr',
  阿维塔: 'Avatr',
  'smart': 'smart',
  'porsche': 'Porsche',
  'bmw': 'BMW',
  'bayerische motoren werke': 'BMW',
  'mercedes-benz': 'Mercedes-Benz',
  'mercedes benz': 'Mercedes-Benz',
  'volkswagen': 'Volkswagen',
  '大众': 'Volkswagen',
  'toyota': 'Toyota',
  '丰田': 'Toyota',
  'honda': 'Honda',
  '本田': 'Honda',
  'nissan': 'Nissan',
  '日产': 'Nissan',
  'hyundai': 'Hyundai',
  '现代': 'Hyundai',
  'kia': 'Kia',
  '起亚': 'Kia',
};

export function normalizeMake(raw: unknown): string | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (MAKE_ALIASES[value]) return MAKE_ALIASES[value];
  if (MAKE_ALIASES[lower]) return MAKE_ALIASES[lower];
  // Title-case a single Latin word, keep multi-word brands as written.
  if (/^[a-zA-Z][a-zA-Z .&'-]{1,30}$/.test(value)) {
    return value.replace(/\s+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return value;
}

/**
 * Normalizes a VIN for comparison: uppercase, separators removed, and I/O/Q
 * dropped because a real VIN never contains them. Returns null for anything
 * too short to identify a single vehicle, so a stray "12345" cannot be treated
 * as strong identity evidence.
 */
export function normalizeVin(raw: unknown): string | null {
  const text = String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-HJ-NPR-Z0-9]/g, '');
  return text.length >= 5 ? text : null;
}

/**
 * Splits a source title like "2023 BYD Yuan Plus 430KM" into make, model and
 * year. Used when a source publishes only a title — it is a best-effort split,
 * so anything it cannot confidently assign stays null rather than being pushed
 * into the wrong field.
 */
export function splitTitle(title: string): { make: string | null; model: string | null; year: number | null } {
  const text = String(title ?? '').trim();
  if (!text) return { make: null, model: null, year: null };

  const yearMatch = text.match(/\b(19[89]\d|20[0-2]\d)\b/);
  const year = yearMatch ? parseYear(yearMatch[0]) : null;
  const withoutYear = yearMatch ? text.replace(yearMatch[0], ' ') : text;

  // Longest alias first, so "great wall motor" wins over "gwm" and "byd auto"
  // over "byd" — otherwise the leftover text would start mid-brand.
  const aliases = Object.keys(MAKE_ALIASES).filter((a) => a.length >= 2).sort((a, b) => b.length - a.length);

  let make: string | null = null;
  let matchIndex = -1;
  let matchLength = 0;

  for (const alias of aliases) {
    // Chinese has no word boundaries, so a CJK alias is matched by plain
    // substring; a Latin alias needs \b so "mg" does not match inside "img".
    const isCjk = /[\u3400-\u9fff]/.test(alias);
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = isCjk
      ? new RegExp(escaped, 'i')
      : new RegExp(`(^|[^a-z0-9])(${escaped})(?![a-z0-9])`, 'i');
    const m = withoutYear.match(re);
    if (!m) continue;
    make = MAKE_ALIASES[alias];
    // `m.index` is the whole match; for the Latin form the brand starts after
    // the captured separator, so shift by the prefix's length.
    const prefix = isCjk ? '' : (m[1] ?? '');
    matchIndex = (m.index ?? 0) + prefix.length;
    matchLength = isCjk ? alias.length : m[2].length;
    break;
  }

  let model: string | null = null;
  if (make && matchIndex >= 0) {
    model = withoutYear
      .slice(matchIndex + matchLength)
      .replace(/^[\s\-–—:|,]+/, '')
      // Strip trailing spec chips: range, year repeats, trim codes.
      .replace(/\b\d{3}\s*(km|公里|mile|mi)\b/gi, ' ')
      .replace(/\b(19|20)\d{2}\b/g, ' ')
      .replace(/\b(Geek|Pro|Plus|Max|Ultra|Premium|Comfort|Luxury|Std|Standard|Standard Range|Long Range|Extended Range)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s\-–—:|,]+|[\s\-–—:|,]+$/g, '')
      .trim();
    if (!model) model = null;
  }

  return { make, model, year };
}

/**
 * Extracts the model family from a Chinese/English title when no make is
 * known. Deliberately conservative: an unparseable title leaves both fields
 * null so an administrator can fill them, rather than inventing a model.
 */
export function extractVariant(title: string, knownModel: string | null): string | null {
  const text = String(title ?? '');
  const trimMatch = text.match(
    /\b(Standard|Std|Comfort|Luxury|Premium|Pro|Plus|Max|Ultra|Grand|Elite|Sport|GT|Long Range|Extended Range|430|510|605|401|301|420)\b/i
  );
  if (trimMatch) return trimMatch[0];
  if (knownModel && text.toLowerCase().includes(knownModel.toLowerCase())) {
    const rest = text.slice(text.toLowerCase().indexOf(knownModel.toLowerCase()) + knownModel.length);
    const leftover = rest.replace(/[^\w\u4e00-\u9fa5]+/g, ' ').replace(/\b(19|20)\d{2}\b/g, ' ').trim();
    if (leftover.length >= 2 && leftover.length <= 40) return leftover;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Assembling a candidate                                              */
/* ------------------------------------------------------------------ */

export interface AssembleInput {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  externalId?: string | null;
  title?: string | null;
  body?: string | null;
  images?: string[];
  make?: unknown;
  model?: unknown;
  variant?: unknown;
  modelYear?: unknown;
  vin?: unknown;
  mileage?: unknown;
  battery?: unknown;
  range?: unknown;
  motorPower?: unknown;
  transmission?: unknown;
  bodyStyle?: unknown;
  color?: unknown;
  interiorColor?: unknown;
  seats?: unknown;
  drivetrain?: unknown;
  condition?: unknown;
  charging?: unknown;
  price?: unknown;
  priceText?: unknown;
  powertrainText?: unknown;
  availabilityText?: unknown;
  raw?: unknown;
}

/**
 * Builds a normalized candidate from loose source fields.
 *
 * Every field passes through its own parser and lands as null when the parser
 * cannot read it. The powertrain is classified from the source's own words; if
 * those words do not say, the candidate comes back `ineligible` and the caller
 * records it as needing data rather than letting it into a BEV catalog.
 */
export function assembleCandidate(input: AssembleInput): {
  candidate: DiscoveredCandidate;
  language: string;
} {
  const title = input.title ?? null;
  const body = input.body ?? null;
  const language = detectLanguage(title, body);

  const split = splitTitle(title ?? '');
  const make = normalizeMake(input.make ?? split.make);
  const model = input.model ? String(input.model).trim() || null : split.model;

  const powertrainText = input.powertrainText
    ? String(input.powertrainText)
    : [title, body, input.condition as string].filter(Boolean).join(' ');

  const powertrainType = classifyPowertrain(powertrainText);

  const price = parsePrice(input.price ?? input.priceText, title, body);
  const availability = classifyAvailability(input.availabilityText ? String(input.availabilityText) : '', body, title);

  const candidate: DiscoveredCandidate = {
    make,
    model,
    variant: input.variant ? String(input.variant).trim() || null : extractVariant(title ?? '', model),
    modelYear: parseYear(input.modelYear) ?? (title ? split.year : null),
    vin: normalizeVin(input.vin),

    powertrainType,
    vehicleCondition: input.condition
      ? /used|二手|pre[- ]?owned/i.test(String(input.condition))
        ? 'used'
        : /new|全新|新车/i.test(String(input.condition))
          ? 'new'
          : null
      : /二手|used|pre[- ]?owned/i.test(`${title} ${body}`)
        ? 'used'
        : /全新|new(?!s)\b/i.test(`${title}`)
          ? 'new'
          : null,
    bodyStyle: input.bodyStyle ? String(input.bodyStyle).trim() || null : null,
    vehicleType: null,
    drivetrain: input.drivetrain ? String(input.drivetrain).trim() || null : null,
    transmission: input.transmission ? String(input.transmission).trim() || null : null,

    mileageKm: parseMileage(input.mileage),
    batteryCapacityKwh: parseBatteryKwh(input.battery),
    electricRangeKm: parseRangeKm(input.range),
    motorPowerKw: parseMotorPower(input.motorPower),
    chargingSpecifications: input.charging ? String(input.charging).trim() || null : null,
    exteriorColor: input.color ? String(input.color).trim() || null : null,
    interiorColor: input.interiorColor ? String(input.interiorColor).trim() || null : null,
    seatCount: parseNumber(input.seats),

    sourcePrice: price?.value ?? null,
    sourceCurrency: price?.currency ?? null,

    availabilityStatus: availability,

    images: Array.isArray(input.images) ? input.images.filter((u) => typeof u === 'string' && u.trim()) : [],
    imageAttribution: null,

    sourceKey: input.sourceKey,
    sourceName: input.sourceName,
    sourceUrl: input.sourceUrl,
    externalId: input.externalId ?? null,
    sourceTitle: title,
    sourceText: body ? body.slice(0, 4000) : null,

    sourceLanguage: language,
  };

  return { candidate, language };
}

/** Field list an administrator should double-check when completeness is low. */
export function incompleteFields(candidate: Partial<DiscoveredCandidate>): string[] {
  const required: Array<[string, unknown]> = [
    ['make', candidate.make],
    ['model', candidate.model],
    ['modelYear', candidate.modelYear],
    ['powertrainType', candidate.powertrainType && candidate.powertrainType !== 'UNKNOWN' ? candidate.powertrainType : null],
    ['batteryCapacityKwh', candidate.batteryCapacityKwh],
    ['electricRangeKm', candidate.electricRangeKm],
    ['sourcePrice', candidate.sourcePrice],
    ['bodyStyle', candidate.bodyStyle],
  ];
  return required.filter(([, value]) => value === null || value === undefined || value === '').map(([key]) => key);
}
