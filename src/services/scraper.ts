// Generic car listing scraper.
// Strategies:
//  1. JSON-LD "Vehicle"/"Product" structured data (most car sites embed this)
//  2. Open Graph + meta tags
//  3. Card/grid HTML patterns (name + price + image links)
//  4. Regex fallbacks
// No external website specific handler is required Ã¢â‚¬â€ it's domain-generic.

import * as cheerio from 'cheerio';
import { looksLikeCookieChallenge, solveCookieChallenge, type CookiePair } from '../lib/bot-cookie.js';
import { extractNextFlightObjects } from '../lib/next-flight.js';
import { extractPageImageUrls, resolveImageAgainstPage, unwrapNextImageUrl } from '../lib/image-url.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export interface ScrapedCar {
  name: string;
  brand?: string;
  modelDate?: string;
  price: number;
  currency?: string;
  image?: string;
  url: string;
  mileage?: string;
  fuel?: string;
  body?: string;
  notes?: string;
  source?: string;
  year?: string;
  transmission?: string;
  tempId?: string;
  category?: string;
  location?: string;
  range?: string;
  battery?: string;
  badge?: string;
  gallery?: string[];
}

// ---------------------------------------------------------------------------
// Fetch layer: realistic browser headers, a per-host cookie jar, and retries.
// Many dealer sites sit behind Cloudflare/nginx and reject a bare request;
// sending a full Sec-Fetch header set and reusing the cookies a bot-check sets
// gets far more pages through. All of this stays domain-generic.
// ---------------------------------------------------------------------------

const HEADER_PROFILES: Array<Record<string, string>> = [
  {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
  },
  {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-GB,en;q=0.8',
    'Upgrade-Insecure-Requests': '1',
  },
  {
    'User-Agent':
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  },
];

// Host -> cookie name/value. Persists for the process so a scan that warms a
// session (e.g. root page) carries it into the listing/detail requests.
const cookieJar = new Map<string, Map<string, string>>();

function jarFor(host: string): Map<string, string> {
  let jar = cookieJar.get(host);
  if (!jar) {
    jar = new Map();
    cookieJar.set(host, jar);
  }
  return jar;
}

function cookieHeader(host: string): string {
  const jar = cookieJar.get(host);
  if (!jar || !jar.size) return '';
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function absorbCookies(host: string, resp: Response): void {
  const jar = jarFor(host);
  const h = resp.headers as unknown as { getSetCookie?: () => string[] };
  const raw: string[] = typeof h.getSetCookie === 'function' ? h.getSetCookie() : resp.headers.get('set-cookie') ? [resp.headers.get('set-cookie') as string] : [];
  for (const line of raw) {
    const pair = line.split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

function absorbCookiePairs(host: string, pairs: CookiePair[]): void {
  if (!pairs.length) return;
  const jar = jarFor(host);
  for (const { name, value } of pairs) jar.set(name, value);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Clears the per-host cookie jar. Used between tests. */
export function resetCookieJar(): void {
  cookieJar.clear();
}

interface FetchResult {
  status: number;
  statusText: string;
  text: string;
  finalUrl: string;
  contentType: string;
}

async function httpGetOnce(url: string, profile: Record<string, string>): Promise<FetchResult> {
  const host = new URL(url).hostname;
  const headers: Record<string, string> = { ...profile };
  const cookie = cookieHeader(host);
  if (cookie) headers.Cookie = cookie;
  const resp = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  absorbCookies(host, resp);
  const text = await resp.text();
  return {
    status: resp.status,
    statusText: resp.statusText,
    text,
    finalUrl: resp.url || url,
    contentType: resp.headers.get('content-type') || '',
  };
}

// Below this byte count a "page" is almost always a block/redirect stub.
const MIN_HTML_BYTES = 200;

export async function fetchPage(url: string): Promise<string> {
  let lastStatus = 0;
  let lastError: Error | null = null;

  for (let i = 0; i < HEADER_PROFILES.length; i++) {
    // Before a retry after a block, warm the session on the site root so we
    // carry whatever cookies the bot-check sets on a first visit.
    if (i > 0 && (lastStatus === 403 || lastStatus === 429 || lastStatus === 503)) {
      try {
        await httpGetOnce(new URL('/', url).href, HEADER_PROFILES[i]);
      } catch {
        /* warm-up is best effort */
      }
    }
    try {
      let r = await httpGetOnce(url, HEADER_PROFILES[i]);

      // Some sites answer with a tiny "set a cookie and reload" handshake. It
      // is larger than MIN_HTML_BYTES, so it used to be accepted as the page and
      // silently produced zero cars. Solve it once and repeat the request with
      // the cookies the handshake computed.
      if (r.status >= 200 && r.status < 300 && looksLikeCookieChallenge(r.text)) {
        const pairs = solveCookieChallenge(r.text, url);
        if (pairs.length) {
          absorbCookiePairs(new URL(url).hostname, pairs);
          r = await httpGetOnce(url, HEADER_PROFILES[i]);
        }
      }

      lastStatus = r.status;
      if (r.status >= 200 && r.status < 300 && r.text.length >= MIN_HTML_BYTES && !looksLikeCookieChallenge(r.text)) {
        return r.text;
      }
      lastError = new Error(`Failed to fetch page: ${r.status} ${r.statusText}`);
      const retryable = r.status === 403 || r.status === 429 || r.status >= 500;
      const emptyBody = r.status >= 200 && r.status < 300;
      if (!retryable && !emptyBody) break;
    } catch (e) {
      lastError = e as Error;
    }
    if (i < HEADER_PROFILES.length - 1) await sleep(250 * (i + 1));
  }
  throw lastError || new Error('Failed to fetch page');
}

function simpleHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

export function toNum(s: string | number): number {
  const cleaned = String(s)
    .replace(/[^\d.-]/g, '')
    .trim();
  return cleaned ? parseFloat(cleaned) : 0;
}

export function normalizePrice(raw: string | number): number {
  // Handles "RWF 12,500,000", "12,500,000 Rwf", "$25,000", "12.5M", "500k", etc.
  if (typeof raw === 'number') return raw > 0 ? Math.round(raw) : 0;
  const s = String(raw).trim();
  if (!s) return 0;
  const m = s.match(/[\d][\d.,\s]*/);
  if (!m) return 0;
  const num = m[0].replace(/[^\d.]/g, '');
  let value = parseFloat(num) || 0;
  // A magnitude suffix only counts when it is a standalone k/m/b directly after
  // the number — never the first letter of a unit like "km", "kWh" or "miles".
  // (Treating any stray "k" as thousands is what turned an odometer reading
  //  "19,310,000 km" into a 19-billion-RWF price.)
  const after = s.slice(s.indexOf(m[0]) + m[0].length);
  const suffix = after.match(/^\s*([kmb])(?![a-zA-Z])/i);
  if (suffix) {
    const unit = suffix[1].toLowerCase();
    if (unit === 'k') value *= 1000;
    else if (unit === 'm') value *= 1000000;
    else if (unit === 'b') value *= 1000000000;
  }
  if (s.includes('$') && !/\bRWF\b|\bFRW\b|\bFrw\b|R\$/i.test(s)) value *= 1350;
  return Math.round(value);
}

// --- Image normalisation ---------------------------------------------------
// Structured data and embedded JSON express images in many shapes: a string, an
// ImageObject ({url}/{contentUrl}/{'@id'}), or arrays of either. Flattening to
// URLs here is what keeps "[object Object]" out of the gallery.
function asImageUrl(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return unwrapNextImageUrl(v.trim());
  if (Array.isArray(v)) {
    for (const x of v) {
      const u = asImageUrl(x);
      if (u) return u;
    }
    return '';
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return asImageUrl(o.url ?? o.contentUrl ?? o['@id'] ?? o.src ?? o.image ?? o.thumbnail ?? o.href);
  }
  return '';
}

function imageUrls(v: unknown): string[] {
  const out: string[] = [];
  const walk = (x: unknown) => {
    if (x == null) return;
    if (Array.isArray(x)) {
      x.forEach(walk);
      return;
    }
    const u = asImageUrl(x);
    if (u) out.push(u);
  };
  walk(v);
  return [...new Set(out.filter((u) => /^https?:|^\/|^\.{0,2}\//i.test(u) || /\.(jpe?g|png|webp|avif|gif)(\?|#|$)/i.test(u)))];
}

// --- Currency ---------------------------------------------------------------
const CURRENCY_PATTERNS: Array<[RegExp, string]> = [
  [/\bRWF\b|\bFRW\b|\bFrw\b|\bRF\s?[\d]/i, 'RWF'],
  [/\bKES\b|\bKSh\b|\bKsh\b/i, 'KES'],
  [/\bUGX\b/i, 'UGX'],
  [/\bTZS\b/i, 'TZS'],
  [/\bZAR\b|(^|\s)R\s?\d/i, 'ZAR'],
  [/\bNGN\b|₦/i, 'NGN'],
  [/\bGHS\b|GH₵/i, 'GHS'],
  [/\bPKR\b|\bRs\.?\s?\d|\bRs\b/i, 'PKR'],
  [/\bINR\b|₹/i, 'INR'],
  [/\bAED\b|د\.إ/i, 'AED'],
  [/\bUSD\b|\bUS\$/i, 'USD'],
  [/\bEUR\b|€/i, 'EUR'],
  [/\bGBP\b|£/i, 'GBP'],
];

export function detectCurrency(sample: string): string {
  if (!sample) return '';
  for (const [re, code] of CURRENCY_PATTERNS) if (re.test(sample)) return code;
  if (/\$/.test(sample)) return 'USD';
  return '';
}

// --- Specs ------------------------------------------------------------------
export interface Specs {
  year: string;
  mileage: string;
  fuel: string;
  transmission: string;
  body: string;
  color: string;
  doors: string;
}

// Pull year/mileage/fuel/etc. out of any block of listing text. Used by both the
// card extractor and the detail-page fallback so they agree on formats.
export function extractSpecs(text: string): Specs {
  const t = text || '';
  const yearM = t.match(/\b(19[89]\d|20[0-4]\d)\b/);
  const mileM = t.match(/(\d[\d.,\s]{2,})\s*(?:km|kms|kilometers?|kilometres?|miles?|mi)\b/i);
  const fuelM = t.match(/\b(petrol|gasoline|gas|diesel|electric|hybrid|plug[-\s]?in|essence|bensin)\b/i);
  const transM = t.match(/\b(automatic|auto|manual|manuel|cvt|tiptronic|dsg|steptronic)\b/i);
  const bodyM = t.match(/\b(suv|sedan|saloon|hatchback|pickup|truck|van|coupe|coupé|convertible|wagon|estate|minivan|mpv|bus)\b/i);
  const colorM = t.match(/\b(white|black|silver|grey|gray|blue|red|green|brown|gold|beige|orange|yellow|purple|maroon|bronze)\b/i);
  const doorsM = t.match(/\b([2-5])\s*(?:doors?|dr\b)/i);
  return {
    year: yearM ? yearM[0] : '',
    mileage: mileM ? mileM[1].replace(/[^\d]/g, '') : '',
    fuel: fuelM ? fuelM[1] : '',
    transmission: transM ? transM[1] : '',
    body: bodyM ? bodyM[1].toLowerCase() : '',
    color: colorM ? colorM[1] : '',
    doors: doorsM ? doorsM[1] : '',
  };
}

// --- Loose JSON mapping -----------------------------------------------------
function firstScalar(v: unknown): string {
  if (v == null) return '';
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = firstScalar(x);
      if (s) return s;
    }
    return '';
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return firstScalar(o.value ?? o.name ?? o.url ?? o.text ?? o['@id'] ?? o.en);
  }
  return String(v).trim();
}

function getKey(obj: Record<string, unknown>, names: string[]): unknown {
  const lower = new Set(names.map((n) => n.toLowerCase()));
  for (const k of Object.keys(obj)) if (lower.has(k.toLowerCase())) return obj[k];
  return undefined;
}

function priceFromUnknown(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === 'number') return v > 0 ? Math.round(v) : 0;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return priceFromUnknown(o.amount ?? o.value ?? o.price ?? o.priceValue ?? o.lowPrice);
  }
  return normalizePrice(String(v));
}

const GENERIC_NAME = /^(buy|sell|used|new|find|search|home|about|contact|login|register|privacy|terms|dealer|dealers|showroom|inventory|listing|listings|cars?|vehicles?)$/i;

// Does this JSON object look like a single car listing we could import?
function looksLikeVehicle(o: Record<string, unknown>): boolean {
  const keys = Object.keys(o);
  if (!keys.length || keys.length > 120) return false;
  const has = (re: RegExp) => keys.some((k) => re.test(k));
  const nameKey = has(/^(name|title|heading|displayname|listingtitle|cartitle|adtitle)$/i);
  if (!nameKey) return false;
  const name = firstScalar(getKey(o, ['name', 'title', 'heading', 'displayName', 'listingTitle', 'carTitle', 'adTitle']));
  if (name.length < 4 || name.length > 160 || !/[a-z]/i.test(name)) return false;
  if (GENERIC_NAME.test(name) || /^https?:\/\//i.test(name)) return false;
  const priceish = has(/price|amount|cost|asking|sale[_-]?price/i);
  const imgs = imageUrls(getKey(o, ['image', 'images', 'photos', 'pictures', 'gallery', 'media', 'photoUrls']));
  const vehicleish = has(/make|brand|model|year|mileage|odometer|fuel|transmission|gearbox|bodytype|bodyType|engine|vin/i);
  return (priceish || imgs.length > 0) && (vehicleish || imgs.length > 0 || priceish);
}

function fromLooseObject(o: Record<string, unknown>, baseUrl: string, pageImages: string[] = []): ScrapedCar | null {
  const name = firstScalar(getKey(o, ['name', 'title', 'heading', 'displayName', 'listingTitle', 'carTitle', 'adTitle', 'model']));

  const price = priceFromUnknown(
    getKey(o, ['price', 'salePrice', 'askingPrice', 'priceValue', 'listPrice', 'amount', 'cost', 'priceNumber', 'cashPrice', 'priceAmount'])
  );
  const imgs = [...new Set([
    ...imageUrls(getKey(o, ['image', 'images', 'photos', 'pictures', 'media', 'photoUrls', 'thumbnail', 'mainImage'])),
    ...imageUrls(getKey(o, ['gallery'])),
  ])]
    .map((u) => resolveImageAgainstPage(u, baseUrl, pageImages))
    .filter(Boolean);
  const rawUrl = firstScalar(getKey(o, ['url', 'link', 'href', 'permalink', 'detailUrl', 'webUrl', 'canonicalUrl']));
  let carUrl = '';
  try {
    carUrl = rawUrl ? new URL(rawUrl, baseUrl).href : '';
  } catch {
    carUrl = '';
  }
  const currency =
    detectCurrency(firstScalar(getKey(o, ['currency', 'priceCurrency', 'currencyCode']))) ||
    detectCurrency(JSON.stringify(getKey(o, ['price', 'amount', 'priceValue']) ?? '')) ||
    '';

  const yearRaw = firstScalar(getKey(o, ['year', 'modelYear', 'registrationYear', 'manufactureYear', 'yearOfManufacture', 'modelDate', 'vehicleModelDate']));
  const yearMatch = (yearRaw || name).match(/\b(19[89]\d|20[0-4]\d)\b/);
  const mileage = firstScalar(getKey(o, ['mileage', 'odometer', 'odometerReading', 'kilometers', 'mileageKm', 'km'])).replace(/[^\d]/g, '');
  const fuel = firstScalar(getKey(o, ['fuel', 'fuelType', 'fueltype']));
  const transmission = firstScalar(getKey(o, ['transmission', 'gearbox', 'transmissionType']));
  const brand = firstScalar(getKey(o, ['brand', 'make', 'manufacturer']));
  const body = firstScalar(getKey(o, ['bodyType', 'body', 'bodyStyle', 'vehicleType']));

  // Reject UI dictionaries and financing/referral widgets that happen to contain
  // a price-like field. A real listing carries a brand or a model year.
  const genericLabels = new Set(['make', 'model', 'year', 'mileage', 'transmission', 'fuel', 'body type', 'price', 'amount']);
  if (genericLabels.has(brand.toLowerCase())) return null;
  if (!brand && !/\b(19[89]\d|20[0-4]\d)\b/.test(name)) return null;
  if (/^(financing|insurance|plan(\\s+[a-z0-9]+)?|auto24)$/i.test(name.trim())) return null;
  const notes = firstScalar(getKey(o, ['description', 'notes', 'details', 'summary', 'subtitle']));
  const location = firstScalar(getKey(o, ['location', 'city', 'region', 'town']));

  const specs = extractSpecs(`${name} ${body} ${notes}`);
  const finalPipe = imgs.length ? imgs : [];


  return {
    name: name.slice(0, 120),
    brand: brand.slice(0, 60),
    modelDate: yearMatch ? yearMatch[1] : '',
    price,
    currency: currency || '',
    image: finalPipe[0] || '',
    gallery: finalPipe.slice(1),
    url: carUrl,
    mileage: mileage || specs.mileage,
    fuel: fuel || specs.fuel,
    body: (body || specs.body).toLowerCase(),
    transmission: transmission || specs.transmission,
    notes: stripHtml(notes).slice(0, 300),
    location,
    year: yearMatch ? yearMatch[1] : '',
    tempId: '',
  };
}

function vehicleBinarySignals(o: Record<string, unknown>): boolean {
  const keys = Object.keys(o).map((k) => k.toLowerCase());
  return keys.some((k) => /make|model|year|mileage|odometer|fuel|transmission|vin/.test(k));
}

// --- Embedded JSON (JS-rendered sites) --------------------------------------
// Next.js/Nuxt/etc. ship the listing data as JSON in the page, not as visible
// HTML. This walks those payloads for vehicle-shaped objects.
const EMBEDDED_MARKERS = [
  '__NEXT_DATA__',
  '__NUXT__',
  '__INITIAL_STATE__',
  '__PRELOADED_STATE__',
  '__APOLLO_STATE__',
  '__REDUX_STATE__',
  '__DATA__',
  'window.__DATA',
];

// Return the balanced {...} or [...] starting at/after startIdx, ignoring
// brackets inside strings. Handles the JS-assignment payloads above.
function extractBalancedJson(text: string, startIdx: number): string | null {
  let i = startIdx;
  while (i < text.length && text[i] !== '{' && text[i] !== '[') i++;
  if (i >= text.length) return null;
  const open = text[i];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return text.slice(i, j + 1);
    }
  }
  return null;
}

function collectLooseVehicles(node: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 9) return;
  if (Array.isArray(node)) {
    for (const n of node) collectLooseVehicles(n, out, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (looksLikeVehicle(obj)) out.push(obj);
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') collectLooseVehicles(v, out, depth + 1);
  }
}

export function extractEmbeddedJson(html: string): unknown[] {
  const blobs: unknown[] = [];
  const tryPush = (raw: string) => {
    const s = (raw || '').trim();
    if (!s) return;
    try {
      blobs.push(JSON.parse(s));
    } catch {
      /* not pure JSON */
    }
  };

  const scriptRe = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptRe.exec(html)) !== null) tryPush(m[1]);

  // Next.js App Router flight payloads are not one JSON document, so they are
  // not part of the balanced-JSON scan above. Expose them to callers too.
  for (const blob of extractNextFlightObjects(html)) blobs.push(blob);

  // JS assignments such as window.__NUXT__ = {...};
  const lower = html.toLowerCase();
  for (const marker of EMBEDDED_MARKERS) {
    const idx = lower.indexOf(marker.toLowerCase());
    if (idx < 0) continue;
    const jsonStr = extractBalancedJson(html, idx + marker.length);
    if (jsonStr) tryPush(jsonStr);
  }
  return blobs;
}

export function extractEmbeddedCars(html: string, baseUrl: string): ScrapedCar[] {
  const nodes: Record<string, unknown>[] = [];
  for (const blob of extractEmbeddedJson(html)) collectLooseVehicles(blob, nodes);
  // Next.js App Router data is streamed through self.__next_f rather than a
  // JSON-LD or __NEXT_DATA__ blob; fold it into the same loose-object walker.
  const nextObjects = extractNextFlightObjects(html);
  for (const blob of nextObjects) collectLooseVehicles(blob, nodes);
  const pageImages = extractPageImageUrls(html, baseUrl);
  const cars: ScrapedCar[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const car = fromLooseObject(node, baseUrl, pageImages);
    if (!car) continue;
    const key = `${car.name.toLowerCase()}|${car.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cars.push(car);
  }
  return cars;
}

// Vehicle-ish schema types across the sites we've seen: Google's Product,
// schema.org Vehicle/Car, and marketplace flavours.
const VEHICLE_TYPES = new Set(['product', 'vehicle', 'car', 'motorvehiclegroup']);

function isVehicleType(type: unknown): boolean {
  if (typeof type === 'string') return VEHICLE_TYPES.has(type.toLowerCase());
  if (Array.isArray(type)) return type.some((t) => typeof t === 'string' && VEHICLE_TYPES.has(t.toLowerCase()));
  return false;
}

// Walk a JSON-LD node tree and collect every vehicle-ish object, wherever it
// sits. Sites nest the listing as `mainEntity`, inside `@graph`, or wrap them in
// an `ItemList`, and all three shapes must be understood.
function collectVehicleNodes(node: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 6) return;

  if (Array.isArray(node)) {
    for (const n of node) collectVehicleNodes(n, out, depth + 1);
    return;
  }

  const obj = node as Record<string, unknown>;

  if (isVehicleType(obj['@type'])) {
    out.push(obj);
    return;
  }

  // Descend into the places a vehicle is commonly nested.
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item', 'mainEntityOfPage', 'hasPart']) {
    if (key in obj) collectVehicleNodes(obj[key], out, depth + 1);
  }
}

function extractJsonLdCars(html: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim()) as unknown;
      const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) collectVehicleNodes(item, results);
    } catch {
      /* skip malformed JSON-LD */
    }
  }
  // Some ItemList wrappers repeat the same vehicle; collapse by name+url.
  const seen = new Set<string>();
  return results.filter((r) => {
    const key = `${String(r.name || '')}|${String(r.url || '')}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Map a JSON-LD Product/Vehicle node into our car shape. Junk (site-level
// schema without a real listing) is filtered out.
function fromJsonLd(node: Record<string, unknown>): ScrapedCar | null {
  if (!node) return null;
  const name = String(node.name || node.model || '').trim();
  const offers = node.offers as Record<string, unknown> | undefined;
  const price = offers
    ? priceFromUnknown(offers.price ?? offers.lowPrice ?? offers.highPrice)
    : priceFromUnknown(node.price);
  const rawImages = imageUrls(node.image);
  const image = rawImages[0] || '';
  const gallery = rawImages.slice(1);
  const brand = node.brand ? firstScalar(node.brand) : '';
  const additionalProperty = Array.isArray(node.additionalProperty) ? (node.additionalProperty as Record<string, unknown>[]) : [];
  const modelDate = String(
    node.vehicleModelDate ||
      node.modelDate ||
      node.yearOfManufacture ||
      node.productionDate ||
      additionalProperty.find((p) => /year|model date/i.test(String(p.name || '')))?.value ||
      ''
  );
  const rawMileage = node.mileageFromOdometer;
  const mileage =
    rawMileage != null
      ? typeof rawMileage === 'object' && !Array.isArray(rawMileage)
        ? firstScalar((rawMileage as Record<string, unknown>).value)
        : firstScalar(rawMileage)
      : additionalProperty.find((p) => /mile|odometer/i.test(String(p.name || '')))?.value || '';
  const mileageDigits = String(mileage || '').replace(/[^\d]/g, '');
  const fuelType = String(node.fuelType || additionalProperty.find((p) => /fuel/i.test(String(p.name || '')))?.value || '');
  const transmission = String(node.vehicleTransmission || node.transmission || '');
  const bodyType = String(node.bodyType || node.vehicleConfiguration || '');

  if (!name || !(price > 0 || image || brand || modelDate)) return null;
  if (name.length > 200 || /(dealer|showroom|about us|buy cars|sell cars|used cars|privacy|terms)/i.test(name)) {
    return null;
  }

  const currency =
    String(offers?.priceCurrency || node.priceCurrency || '') ||
    detectCurrency(JSON.stringify(offers?.price ?? node.price ?? '')) ||
    detectCurrency(String(node.description || '')) ||
    '';

  return {
    name: name.slice(0, 120),
    brand: String(brand || ''),
    modelDate: modelDate ? String(modelDate).slice(0, 4) : '',
    price,
    currency,
    image,
    gallery,
    url: '',
    mileage: mileageDigits,
    fuel: fuelType,
    body: bodyType,
    transmission,
    notes: node.description ? stripHtml(String(node.description)).slice(0, 300) : '',
  };
}

function stripHtml(s: string): string {
  return String(s).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

// Ignore logos, sprites, badges, tracking pixels, share/OG art, contact icons
// and tiny icons — anything that is clearly chrome, not a photo of the car.
function isUsableImage(src: string): boolean {
  const s = unwrapNextImageUrl(src).trim();
  if (!s) return false;
  if (/^(data|blob|javascript):/i.test(s)) return false;
  // Scraper artefacts: a null byte or a second absolute URL glued into the path.
  if (/%00|%2500/i.test(s)) return false;
  if (/https?:\/\/[^/]+\/.*https?:\/\//i.test(s)) return false;
  if (/https?%3a%2f%2f/i.test(s)) return false;
  if (
    /(logo|icon|sprite|favicon|avatar|placeholder|banner|badge|flag|loader|spinner|payment|social|watermark|illustration|widget|inspection|share|og[_-]?img|ogimage|og[_-]?image|download|contact|mail|email|whatsapp|telegram|wechat|weixin|qrcode|qr[_-]?code|default|no[_-]?image|coming[_-]?soon)/i.test(
      s
    )
  ) {
    return false;
  }
  if (!/\.(jpe?g|png|webp|avif|gif)(\?|#|$)/i.test(s) && !/\/(images?|photos?|media|assets|cdn)\//i.test(s)) {
    return false;
  }
  // Skip explicitly tiny renditions.
  if (/[?&](w|width)=([1-9][0-9]?)(?![0-9])/i.test(s)) return false;
  if (/_(?:thumb|thumbnail|small|icon|tiny|mini|low[_-]?res)\b/i.test(s)) return false;
  return true;
}

// Resolve any lazy-loaded / srcset variant to an absolute URL, preferring the
// largest rendition so we don't import a 300px thumbnail.
function pickBestSrc($: cheerio.CheerioAPI, el: unknown): string {
  const img = $(el as never);
  const candidates: string[] = [];
  const srcset = img.attr('srcset') || img.attr('data-srcset') || '';
  if (srcset) {
    for (const part of srcset.split(',')) {
      const bits = part.trim().split(/\s+/);
      if (bits[0]) {
        const w = bits[1] ? parseInt(bits[1], 10) : 0;
        candidates.push(`${w} ${bits[0]}`);
      }
    }
    candidates.sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
  }
  // Lazy-load attributes hold the real file; `src` is often just a placeholder.
  const direct =
    img.attr('data-src') ||
    img.attr('data-lazy-src') ||
    img.attr('data-original') ||
    img.attr('data-lazy') ||
    img.attr('data-image') ||
    img.attr('data-original-src') ||
    img.attr('data-echo') ||
    '';
  if (direct && isUsableImage(direct)) candidates.push(`0 ${direct}`);
  const plain = (img.attr('src') || '').trim();
  if (plain && isUsableImage(plain)) candidates.push(`0 ${plain}`);
  // srcset renditions were scored above; sort once and take the widest.
  const best = candidates.sort((a, b) => parseInt(b, 10) - parseInt(a, 10))[0];
  return best ? unwrapNextImageUrl(best.slice(best.indexOf(' ') + 1).trim()) : '';
}

// Collect every distinct usable image on a page, in document order.
export function collectPageImages(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const found: string[] = [];
  const seen = new Set<string>();

  const push = (raw: string) => {
    if (!raw) return;
    let full = '';
    try {
      full = new URL(unwrapNextImageUrl(raw.trim()), baseUrl).href;
    } catch {
      return;
    }
    if (!/^https?:/i.test(full) || seen.has(full)) return;
    if (!isUsableImage(full)) return;
    seen.add(full);
    found.push(full);
  };

  // Structured data first — most authoritative and highest quality.
  for (const node of extractJsonLdCars(html)) {
    for (const u of imageUrls(node.image)) push(u);
  }

  // Thumbnail/carousel containers, then any <img>.
  const scopes = [
    "[class*='gallery']", "[class*='carousel']", "[class*='slider']",
    "[class*='lightbox']", "[class*='photos']", "[class*='media']",
  ];
  for (const sel of scopes) {
    $(sel).find('img').each((_, el) => push(pickBestSrc($, el)));
  }
  $('img').each((_, el) => push(pickBestSrc($, el)));

  // <source srcset> inside <picture>, and srcset on the <img> itself (all sizes).
  $('source[srcset]').each((_, el) => {
    const sset = $(el).attr('srcset') || '';
    const last = sset.split(',').map((p) => p.trim().split(/\s+/)[0]).filter(Boolean).pop();
    if (last) push(last);
  });
  $('img').each((_, el) => {
    const sset = $(el).attr('srcset') || $(el).attr('data-srcset') || '';
    if (!sset) return;
    const urls = sset.split(',').map((p) => p.trim().split(/\s+/)[0]).filter(Boolean);
    for (const u of urls) push(u);
  });

  // Background images sometimes carry the only photo.
  $('[style*="background"]').each((_, el) => {
    const style = $(el).attr('style') || '';
    const m = style.match(/url\((['"]?)(.*?)\1\)/i);
    if (m && m[2]) push(m[2]);
  });

  return found;
}

// Fold a duplicate candidate into the one we're keeping, filling in blanks and
// preferring the richer gallery. The same car often arrives three times (JSON-LD,
// embedded JSON, HTML card); this is what stops that becoming three listings.
function mergeCarInto(target: ScrapedCar, src: ScrapedCar): void {
  if (!target.image && src.image) target.image = src.image;
  if (!target.url && src.url) target.url = src.url;
  if (!target.price && src.price) target.price = src.price;
  if (!target.notes && src.notes) target.notes = src.notes;
  if (!target.year && src.year) target.year = src.year;
  if (!target.mileage && src.mileage) target.mileage = src.mileage;
  if (!target.fuel && src.fuel) target.fuel = src.fuel;
  if (!target.transmission && src.transmission) target.transmission = src.transmission;
  if (!target.body && src.body) target.body = src.body;
  if (!target.brand && src.brand) target.brand = src.brand;
  if (!target.location && src.location) target.location = src.location;
  if (!target.currency && src.currency) target.currency = src.currency;
  if ((src.gallery || []).length > (target.gallery || []).length) target.gallery = src.gallery;
}

// Prefer the canonical listing URL as identity; fall back to the name so cars
// whose link we could not resolve still collapse sensibly.
function carKey(c: ScrapedCar): string {
  if (c.url) {
    try {
      const u = new URL(c.url);
      return (u.origin + u.pathname).replace(/\/+$/, '').toLowerCase();
    } catch {
      /* fall through to name */
    }
  }
  return 'name:' + c.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function dedupe(cars: (ScrapedCar | null)[]): ScrapedCar[] {
  const byKey = new Map<string, ScrapedCar>();
  const order: string[] = [];
  for (const c of cars) {
    if (!c) continue;
    const key = carKey(c);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, c);
      order.push(key);
    } else {
      mergeCarInto(existing, c);
    }
  }
  return order.map((k) => byKey.get(k)!);
}

// Order photos sensibly, cap the count, drop the hero and anything unusable.
const MAX_GALLERY = 12;

export function mergeImages(groups: string[] | string[][], extra: string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const list: string[][] = Array.isArray(groups[0]) ? (groups as string[][]) : [groups as string[]];
  for (const g of [extra, ...list]) {
    for (const raw of g) {
      if (!raw) continue;
      const s = raw.trim();
      if (!s || seen.has(s) || !isUsableImage(s)) continue;
      if (!/^https?:/i.test(s) && !s.startsWith('/')) continue;
      seen.add(s);
      out.push(s);
      if (out.length >= MAX_GALLERY) return out;
    }
  }
  return out;
}

export async function findListingPages(html: string, baseUrl: string): Promise<string[]> {
  const $ = cheerio.load(html);
  const candidates = new Map<string, number>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const text = $(el).text().trim();
    if (!href || href.startsWith('javascript:') || href === '#') return;
    let full: string;
    try {
      full = new URL(href, baseUrl).href;
    } catch {
      return;
    }
    if (!full.startsWith('http')) return;
    const u = new URL(full);
    if (u.hostname !== new URL(baseUrl).hostname) return;
    if (/\/car|\/vehicle|\/listing|\/detail|\/inventory|\/\d{4,}/.test(u.pathname.toLowerCase()) || /\d{4,}/.test(u.pathname)) {
      if (text.length > 3 && text.length < 120) {
        candidates.set(full, (candidates.get(full) || 0) + 1);
      }
    }
  });
  return [...candidates.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k]) => k);
}

// Find the "next page" of a listing so we can gather more than page 1. We only
// trust explicit signals (rel=next, a "Next" control) — never guess a page
// number — so we don't crawl unrelated URLs.
function findNextPage(html: string, url: string): string | null {
  const $ = cheerio.load(html);
  const raws: string[] = [];
  const add = (href: string | undefined) => {
    if (href) raws.push(href);
  };
  add($('link[rel="next"]').attr('href'));
  add($('a[rel="next"]').attr('href'));
  $('a').each((_, el) => {
    const $a = $(el);
    const text = $a.text().trim().toLowerCase();
    const aria = ($a.attr('aria-label') || '').toLowerCase();
    const title = ($a.attr('title') || '').toLowerCase();
    if (/^(next|next page|next →|›|»|→|older|more cars|more results)$/.test(text) || /next/.test(aria) || /next/.test(title)) {
      add($a.attr('href'));
    }
  });

  const current = url.split('#')[0].replace(/\/$/, '');
  for (const raw of raws) {
    if (!raw || raw.startsWith('javascript:') || raw === '#') continue;
    let full: string;
    try {
      full = new URL(raw, url).href;
    } catch {
      continue;
    }
    if (!/^https?:/i.test(full)) continue;
    if (new URL(full).hostname !== new URL(url).hostname) continue;
    if (full.split('#')[0].replace(/\/$/, '') === current) continue;
    return full;
  }
  return null;
}

const MAX_LIST_PAGES = 3;

// Attempt to extract structured cards from a listing page HTML.
function extractCards(html: string, baseUrl: string): ScrapedCar[] {
  const $ = cheerio.load(html);
  const cards: ScrapedCar[] = [];

  const cardSelectors = [
    "article[class*='card']", "[class*='car-card']", "[class*='vehicle-card']",
    "[class*='listing-card']", "[class*='product-card']", "[class*='card-item']",
    "[class*='item-card']", "[class*='car-item']", "[class*='vehicle-item']",
    "[class*='listing-item']", "[class*='product-item']", "[class*='search-result']",
  ];
  const seenLinks = new Set<string>();
  for (const sel of cardSelectors) {
    $(sel).each((_, el) => {
      if (cards.length >= 50) return;
      const node = $(el);
      const link = node.find('a[href]').first().attr('href') || '';
      let full = '';
      try {
        full = link ? new URL(link, baseUrl).href : '';
      } catch {
        full = '';
      }
      if (full && seenLinks.has(full)) return;
      if (full) seenLinks.add(full);

      let name = node.find("[class*='car-title'], [class*='title'], [class*='name'], h2, h3").first().text().trim();
      if (!name) name = node.find('a[href]').first().text().trim();
      let priceRaw = '';
      node.find("[class*='price'], [data-price]").each((_, p) => {
        const t = $(p).text().trim();
        if (/\d/.test(t) && !priceRaw) priceRaw = t;
      });
      if (!priceRaw) {
        const money = node.text().match(/(?:RWF|FRW|Frw|Fr\.?|RF|KSh|KES|UGX|TZS|ZAR|NGN|PKR|Rs\.?|₹|₦|\$|€|£)\s?[\d][\d.,\s]{2,}/i);
        if (money) priceRaw = money[0];
      }
      const imgSrc = pickBestSrc($, node.find('img').first().get(0));
      // Every distinct photo inside this card becomes gallery content.
      const cardImgs: string[] = [];
      const cardSeen = new Set<string>();
      node.find('img').each((_, im) => {
        const raw = pickBestSrc($, im);
        if (!raw) return;
        let full = '';
        try {
          full = new URL(raw, baseUrl).href;
        } catch {
          return;
        }
        if (!isUsableImage(full) || cardSeen.has(full)) return;
        cardSeen.add(full);
        cardImgs.push(full);
      });
      let hero = '';
      if (imgSrc) {
        try {
          hero = new URL(imgSrc, baseUrl).href;
        } catch {
          hero = '';
        }
      }
      const rest = cardImgs.filter((u) => u !== hero);
      const specText = node.find("[class*='spec'], [class*='meta'], [class*='details'], [class*='features']").text() || node.text();
      const specs = extractSpecs(`${name} ${specText}`);
      const currency = detectCurrency(priceRaw) || detectCurrency(specText);

      if (!name && !imgSrc) return;

      cards.push({
        name: name.slice(0, 120),
        price: normalizePrice(priceRaw),
        currency: currency || undefined,
        image: hero,
        gallery: rest,
        url: full,
        year: specs.year,
        mileage: specs.mileage,
        fuel: specs.fuel,
        transmission: specs.transmission,
        body: specs.body,
      });
    });
    if (cards.length >= 50) break;
  }
  return cards;
}

// Site name: prefer og:site_name, then title-after-dash, then hostname
// Pull the registrable brand label out of a hostname without a public-suffix
// list: drop the TLD, drop a second-level suffix (co/com/net/org/gov/ac/...),
// and keep what remains (olx.com.pk -> olx, cars.rw.cari.africa -> cari).
function brandFromHost(hostname: string): string {
  const labels = hostname.toLowerCase().replace(/^www\./, '').split('.');
  const secondLevel = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go']);
  let i = labels.length - 1;
  if (i > 0 && secondLevel.has(labels[i - 1])) i -= 1;
  return labels[i - 1] || labels[0] || hostname;
}

function readSiteName(html: string, url: string): string {
  const ogSite = html.match(/<meta\s+property=["']og:site_name["']\s+content=["']([^"']+)["']/i);
  if (ogSite) return ogSite[1].trim().slice(0, 80);

  const appName = html.match(/<meta\s+name=["']application-name["']\s+content=["']([^"']+)["']/i);
  if (appName) return appName[1].trim().slice(0, 80);

  const host = new URL(url).hostname;
  const brand = brandFromHost(host);

  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  if (titleMatch && brand.length >= 3 && !/^\d+$/.test(brand)) {
    const parts = titleMatch[1]
      .split(/\s*[-|\u2013\u2014]\s*/)
      .map((p) => p.trim())
      .filter(Boolean);
    // Titles often end in a bare listing id ("- Cars - 1119678637"); ignore
    // numeric segments and prefer one that names the site's own brand.
    const named = parts.filter((p) => !/^\d+$/.test(p) && p.length > 1);
    const branded = named.find((p) => p.toLowerCase().includes(brand));
    if (branded) return branded.slice(0, 80);
  }

  return host.replace(/^www\./i, '').slice(0, 80);
}

// A single-vehicle detail page is identified by JSON-LD Vehicle/Product schema
// that describes the page subject, not a grid of inventory. On those pages the
// "related cars" / "recently viewed" sections describe *other* cars, so we must
// not treat them as listings.
function looksLikeSingleCarPage(html: string, url: string, jsonCars: ScrapedCar[]): boolean {
  // No schema, or more than one vehicle on the page: treat it as a listing.
  if (jsonCars.length !== 1) return false;
  const subject = jsonCars[0].name || '';
  if (!subject) return false;

  const $ = cheerio.load(html);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // The page subject is named by the main heading. This is the decisive signal:
  // on a listing page the h1 is "Cars for sale in Kigali", while on a detail page
  // it is the car's own name.
  const h1 = norm($('h1').first().text());
  if (h1 && h1.length > 3) {
    const s = norm(subject);
    if (h1 === s || h1.includes(s) || s.includes(h1)) return true;
  }

  // Open Graph says the page subject is a product.
  if (/^product$/i.test(($('meta[property="og:type"]').attr('content') || '').trim())) return true;

  // A breadcrumb trail (category > specific vehicle) marks a detail page.
  const crumbs = $('[class*="breadcrumb"] a, nav[aria-label*="readcrumb"] a')
    .map((_, el) => norm($(el).text()))
    .get()
    .filter((t) => t.length > 1);
  if (crumbs.length >= 2 && norm(subject).includes(crumbs[crumbs.length - 1])) return true;

  // The URL is a specific listing slug and the title names this exact car.
  const path = new URL(url).pathname;
  if (/\/(car|vehicle|listing|detail|item|auto|vehicles|cars)\/[^/]+\/?$/i.test(path)) {
    const title = norm($('title').text());
    if (title && (title.includes(norm(subject)) || norm(subject).includes(title.split(' for ')[0]))) {
      return true;
    }
  }

  return false;
}

// Extract just the vehicle described by a single-car detail page. Photos are
// limited to the car itself: containers that sit inside a related/recommended
// section belong to other vehicles and are skipped.
function extractSingleCar(html: string, url: string, jsonCars: ScrapedCar[]): ScrapedCar {
  const $ = cheerio.load(html);
  const fromLd = jsonCars[0];

  // Mark related/similar listings so their photos are never collected.
  const NOISE = [
    "[class*='related']", "[class*='recommend']", "[class*='similar']",
    "[class*='also-view']", "[class*='recently']", "[class*='upsell']",
    "[class*='popular-cars']", "[class*='other-cars']", "[class*='more-cars']",
    "[class*='compare']", "[class*='sidebar-car']", "[class*='widget-car']",
  ];

  // Work on a clone with the noise sections stripped out.
  const $clean = cheerio.load(html);
  for (const sel of NOISE) {
    $clean(sel).remove();
  }
  // Also drop any listing link, so following-the-cars heuristic cannot see them.
  $clean('a[href]').each((_, el) => {
    const href = $clean(el).attr('href') || '';
    if (/\/(car|vehicle|listing|auto|stock)\//i.test(href) || /^\/[a-z0-9-]+-\d{4}/i.test(href)) {
      $clean(el).removeAttr('href');
    }
  });

  const scopedImages = collectPageImages($clean.html(), url);
  const merged = mergeImages([scopedImages, fromLd.gallery || []], [fromLd.image || '']);
  const hero = fromLd.image || merged[0] || '';

  const car: ScrapedCar = {
    ...fromLd,
    image: hero,
    gallery: merged.filter((u) => u !== hero).slice(0, MAX_GALLERY),
    url,
    source: 'json-ld',
    currency: fromLd.currency || '',
  };

  if (!car.currency) {
    const metaDescription =
      $('meta[property="og:description"]').attr('content') ||
      $('meta[name="description"]').attr('content') ||
      '';
    car.currency = detectCurrency(metaDescription) || detectCurrency($('body').text().slice(0, 4000)) || '';
  }

  // Fill gaps from the visible detail page (price/specs not in schema).
  if (!car.price || !car.mileage || !car.fuel || !car.transmission) {
    const text = $('body').text().slice(0, 60000);
    if (!car.price) {
      const m = text.match(/(?:RF|RWF|Frw|Fr\.?)\s*[\d.,]{5,}/i);
      if (m) car.price = normalizePrice(m[0]);
    }
    if (!car.mileage) {
      const m = text.match(/([\d.,]{4,})\s*(?:km|kms?|kilomet)/i);
      if (m) car.mileage = m[1].replace(/\D/g, '');
    }
    if (!car.fuel) {
      const m = text.match(/\b(petrol|gasoline|diesel|electric|hybrid|essence)\b/i);
      if (m) car.fuel = m[1];
    }
    if (!car.transmission) {
      const m = text.match(/\b(automatic|manual|auto|manuel)\b/i);
      if (m) car.transmission = m[1];
    }
  }

  if (!car.name) {
    const h1 = $('h1').first().text().trim();
    if (h1) car.name = h1.slice(0, 120);
  }

  return car;
}

// Every structured source for a page, reconciled: JSON-LD plus embedded JSON.
function structuredCars(html: string, pageUrl: string): ScrapedCar[] {
  const ld = extractJsonLdCars(html)
    .map(fromJsonLd)
    .filter((c): c is ScrapedCar => Boolean(c))
    .map((c) => ({ ...c, source: 'json-ld', url: c.url || '' }));
  const embedded = extractEmbeddedCars(html, pageUrl).map((c) => ({ ...c, source: 'embedded-json', url: c.url || '' }));
  return dedupe([...ld, ...embedded]);
}

// Main entry: scan a car listing URL and return structured car candidates.
export async function scanCarUrl(url: string): Promise<{ siteName: string; count: number; cars: ScrapedCar[] }> {
  const base = new URL(url).origin;
  const html = await fetchPage(url);
  const cars: ScrapedCar[] = [];

  // Structured sources: JSON-LD first (authoritative for the page subject), then
  // JS-embedded JSON for frameworks that ship data instead of markup.
  const jsonLdCars = extractJsonLdCars(html)
    .map(fromJsonLd)
    .filter((c): c is ScrapedCar => Boolean(c))
    .map((c) => ({ ...c, source: 'json-ld', url: c.url || '' }));
  const embeddedCars = extractEmbeddedCars(html, url).map((c) => ({ ...c, source: 'embedded-json', url: c.url || '' }));
  const structured = dedupe([...jsonLdCars, ...embeddedCars]);
  // Trust JSON-LD for subject detection when present, so "related cars" hiding
  // in embedded JSON cannot disguise a detail page as a listing.
  const subjectCars = jsonLdCars.length ? jsonLdCars : embeddedCars;

  // A single-car detail URL describes one car. Return only that car, with all
  // of its photos â€” never the related inventory sitting on the same page.
  if (looksLikeSingleCarPage(html, url, subjectCars)) {
    const single = extractSingleCar(html, url, structured.length ? structured : subjectCars);
    return {
      siteName: readSiteName(html, url),
      count: single.name || single.price ? 1 : 0,
      cars: single.name || single.price ? [{ ...single, tempId: `scraped-${simpleHash(url)}-0` }] : [],
    };
  }

  cars.push(...structured);

  // HTML card extraction (covers sites with no structured data at all).
  cars.push(...extractCards(html, url).map((c) => ({ ...c, source: 'cards' })));

  // Follow pagination so a listing yields more than its first page.
  if (cars.length > 0 && cars.length < 50) {
    const visited = new Set<string>([url.split('#')[0]]);
    let next = findNextPage(html, url);
    for (let p = 0; p < MAX_LIST_PAGES && next && cars.length < 50; p++) {
      const key = next.split('#')[0];
      if (visited.has(key)) break;
      visited.add(key);
      let pageHtml: string;
      try {
        pageHtml = await fetchPage(next);
      } catch {
        break;
      }
      const more = dedupe([
        ...structuredCars(pageHtml, next),
        ...extractCards(pageHtml, next).map((c) => ({ ...c, source: 'cards' })),
      ]);
      for (const c of more) {
        const existing = cars.find((x) => carKey(x) === carKey(c));
        if (existing) mergeCarInto(existing, c);
        else cars.push(c);
      }
      next = findNextPage(pageHtml, next);
    }
  }

  // Strategy 3: follow detail links to harvest the full photo set. A listing
  // page rarely has every angle, so visit detail pages unless we already have a
  // rich gallery on every candidate.
  const MIN_PHOTOS = 4;
  const needsDetail = cars.some((c) => 1 + (c.gallery?.length || 0) < MIN_PHOTOS);
  if (needsDetail) {
    const links = await findListingPages(html, base);
    const subset = links.slice(0, 8);
    const pages = await Promise.allSettled(
      subset.map(async (l) => {
        const detailHtml = await fetchPage(l);
        // Related/recommended sections describe other cars; their photos must
        // never be attributed to this listing.
        const $cleanDetail = cheerio.load(detailHtml);
        for (const sel of [
          "[class*='related']", "[class*='recommend']", "[class*='similar']",
          "[class*='also-view']", "[class*='recently']", "[class*='upsell']",
        ]) {
          $cleanDetail(sel).remove();
        }
        const detailImgs = collectPageImages($cleanDetail.html(), l);
        const fromLd = structuredCars(detailHtml, l);
        if (fromLd.length) {
          return fromLd.map((c) => ({
            ...c,
            source: 'json-ld-detail',
            url: l,
            // Prefer the full page's photos; keep JSON-LD ones as a fallback.
            gallery: mergeImages(detailImgs, [c.image || '', ...(c.gallery || [])]),
          }));
        }
        const ogTitle = detailHtml.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
        const ogImg = detailHtml.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
        const priceMatch = detailHtml.match(/["']price["'][:\s]*["']?([\d.,\s]+)/i);
        const hero = ogImg ? ogImg[1] : detailImgs[0] || '';
        return [
          {
            name: ogTitle
              ? ogTitle[1].replace(/\s*[-|\u2013]\s*[^|]*$/, '').trim().slice(0, 120)
              : new URL(l).pathname.split('/').pop()?.replace(/[-_]/g, ' ') || '',
            price: priceMatch ? normalizePrice(priceMatch[1]) : 0,
            image: hero,
            gallery: mergeImages(detailImgs, [hero]),
            url: l,
            source: 'detail',
            currency: '',
          },
        ];
      })
    );
    for (const p of pages) {
      if (p.status !== 'fulfilled' || !Array.isArray(p.value)) continue;
      for (const detailCar of p.value as ScrapedCar[]) {
        // Merge into the matching listing-page car instead of duplicating it.
        const existing = cars.find(
          (c) =>
            c.url === detailCar.url ||
            (!!c.name &&
              !!detailCar.name &&
              c.name.toLowerCase().trim() === detailCar.name.toLowerCase().trim())
        );
        if (existing) {
          const all = mergeImages([detailCar.gallery || []], [existing.image || '']);
          existing.image = existing.image || detailCar.image || '';
          existing.gallery = all.filter((u) => u !== (existing.image || '')).slice(0, MAX_GALLERY);
          if (!existing.url && detailCar.url) existing.url = detailCar.url;
          if (!existing.price && detailCar.price) existing.price = detailCar.price;
          if (!existing.notes && detailCar.notes) existing.notes = detailCar.notes;
        } else {
          cars.push(detailCar);
        }
      }
    }
  }

  const siteName = readSiteName(html, url);

  const cleaned = dedupe(cars.filter((c) => c.name || c.price)).map((c, i) => ({
    ...c,
    // Final pass: guarantee the hero is excluded from its own gallery and cap size.
    gallery: mergeImages([c.gallery || []], [c.image || '']).filter((u) => u !== (c.image || '')),
    tempId: `scraped-${simpleHash(c.url || c.name || 'x')}-${i}`,
  }));

  return {
    siteName,
    count: cleaned.length,
    cars: cleaned.slice(0, 50),
  };
}
