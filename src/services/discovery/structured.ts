import * as cheerio from 'cheerio';
import { extractNextFlightObjects } from '../../lib/next-flight.js';
import { extractPageImageUrls, resolveImageAgainstPage } from '../../lib/image-url.js';

/**
 * Reads vehicle facts out of a public web page, without any site-specific
 * knowledge.
 *
 * Three layers, tried in order of reliability:
 *
 *  1. **JSON-LD** (`schema.org/Vehicle`, `Car`, `Product`). Published by the
 *     site itself for search engines, so it is the most accurate and the least
 *     intrusive thing to read.
 *  2. **Framework hydration state** (`__NEXT_DATA__`, `__NUXT__`,
 *     `__INITIAL_STATE__`, `window.__PRELOADED_STATE__`, `application/json`
 *     script blocks). Server-rendered apps put the page's real data here.
 *  3. **Meta tags** (`og:title`, `og:image`, `og:description`). Enough for a
 *     single-vehicle page, useless for a listing page.
 *
 * The mapper is deliberately loose and returns *loose fields*; nothing is
 * normalized here. `normalize.ts` classifies and parses, so a wrong guess about
 * units never gets baked into a candidate at this layer.
 */

export interface LooseVehicleFields {
  title?: string;
  body?: string;
  make?: string;
  model?: string;
  variant?: string;
  modelYear?: string | number;
  mileage?: string;
  battery?: string;
  range?: string;
  motorPower?: string;
  transmission?: string;
  bodyStyle?: string;
  color?: string;
  interiorColor?: string;
  seats?: string | number;
  drivetrain?: string;
  condition?: string;
  charging?: string;
  price?: number;
  priceText?: string;
  powertrainText?: string;
  availabilityText?: string;
  vin?: string;
  images: string[];
  url?: string;
}

function asString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    for (const item of value) {
      const s = asString(item);
      if (s) return s;
    }
    return '';
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return asString(o.value ?? o.name ?? o.url ?? o.text ?? o['@id'] ?? o.en);
  }
  return String(value).trim();
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = asString(value).replace(/[^\d.]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Collects image URLs from any of the shapes schema.org and page state use. */
function collectImages(value: unknown, out: string[]): void {
  if (!value) return;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value) || value.startsWith('//') || /\.(jpe?g|png|webp|avif)(\?|$)/i.test(value)) {
      out.push(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectImages(item, out);
    return;
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    collectImages(o.url ?? o.contentUrl ?? o.image ?? o.src ?? o.imageUrl ?? o.pic, out);
  }
}

function imageList(...values: unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) collectImages(value, out);
  return [...new Set(out)];
}

/* ------------------------------------------------------------------ */
/* JSON-LD                                                             */
/* ------------------------------------------------------------------ */

const VEHICLE_TYPES = /^(vehicle|car|product|vehiclemodel|motorvehicle|automobile|individualproduct)$/i;

function typeMatches(value: unknown): boolean {
  if (typeof value === 'string') return VEHICLE_TYPES.test(value.split('/').pop() ?? '');
  if (Array.isArray(value)) return value.some((v) => typeMatches(v));
  return false;
}

/** Pulls every JSON-LD block out of a page, flattened to a node list. */
export function extractJsonLdNodes(html: string): Record<string, unknown>[] {
  const nodes: Record<string, unknown>[] = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim()) as unknown;
      walkJsonLd(parsed, nodes);
    } catch {
      // Malformed JSON-LD is one site's problem, not the whole page's.
    }
  }
  return nodes;
}

function walkJsonLd(value: unknown, out: Record<string, unknown>[]): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) walkJsonLd(item, out);
    return;
  }
  const node = value as Record<string, unknown>;
  if (typeMatches(node['@type']) && (node.name || node.model || node.offers)) out.push(node);
  // ItemList / mainEntity wrappers carry the real nodes one level down.
  for (const key of ['itemListElement', 'item', 'mainEntity', 'hasPart', 'isSimilarTo']) {
    if (node[key]) walkJsonLd(node[key], out);
  }
}

/* ------------------------------------------------------------------ */
/* Hydration state                                                     */
/* ------------------------------------------------------------------ */

/** Extracts candidate JSON blobs embedded by common front-end frameworks. */
export function extractStateBlobs(html: string): unknown[] {
  const blobs: unknown[] = [];
  // One script can match more than one pattern (a __NEXT_DATA__ block is also a
  // generic application/json block), so identical text is only ever read once.
  const seen = new Set<string>();

  const next = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (next) pushParsed(next[1], blobs, seen);

  const nuxt = html.match(/window\.__NUXT__\s*=\s*([\s\S]*?);?\s*<\/script>/i);
  if (nuxt) pushParsed(nuxt[1], blobs, seen);

  for (const name of ['__INITIAL_STATE__', '__PRELOADED_STATE__', '__APOLLO_STATE__', '__DATA__']) {
    const re = new RegExp(`window\\.${name}\\s*=\\s*([\\s\\S]*?);\\s*(?:<\\/script>|window\\.)`, 'i');
    const m = html.match(re);
    if (m) pushParsed(m[1], blobs, seen);
  }

  // Generic JSON script blocks: <script type="application/json">{...}</script>
  const jsonScript = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = jsonScript.exec(html)) !== null) pushParsed(m[1], blobs, seen);

  // Next.js App Router streams its page data through self.__next_f instead of
  // publishing a __NEXT_DATA__ block.
  blobs.push(...extractNextFlightObjects(html));

  return blobs;
}

function pushParsed(raw: string, out: unknown[], seen?: Set<string>): void {
  const trimmed = raw.trim();
  if (seen) {
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
  }
  try {
    out.push(JSON.parse(trimmed));
  } catch {
    // Some state blobs are valid JS but not JSON (undefined, single quotes);
    // skipping is correct — guessing at them would mean writing a JS evaluator.
  }
}

const NAME_KEYS = ['name', 'title', 'seriesName', 'carName', 'modelName', 'displayName', 'seriesname', 'carname'];
const PRICE_KEYS = ['price', 'salePrice', 'officialPrice', 'guidePrice', 'priceValue', 'dealerPrice', 'amount', 'minPrice'];
const RANGE_KEYS = ['range', 'cltcRange', 'nedcRange', 'endurance', 'pureElectricRange', 'electricRange', 'evRange'];
const BATTERY_KEYS = ['battery', 'batteryCapacity', 'batteryKwh', 'capacity', 'batterySize'];
const POWER_KEYS = ['motorPower', 'power', 'maxPower', 'motorKw', 'powerKw'];
const YEAR_KEYS = ['year', 'modelYear', 'modelDate', 'yearOfManufacture', 'productionDate', 'saleYear'];
const IMAGE_KEYS = ['image', 'images', 'img', 'imgurl', 'imageUrl', 'pic', 'pics', 'cover', 'coverImage', 'outerPic'];
const MILEAGE_KEYS = ['mileage', 'mileageKm', 'odometer', 'mileageFromOdometer'];
const FUEL_KEYS = ['fuelType', 'fuel', 'energyType', 'powerType', 'powertrain', 'energy'];
const VIN_KEYS = ['vin', 'VIN', 'vehicleIdentificationNumber'];
const BODY_KEYS = ['bodyType', 'bodyStyle', 'bodytype', 'carType', 'vehicleType'];
const TRANS_KEYS = ['transmission', 'gearbox', 'vehicleTransmission'];
const COLOR_KEYS = ['color', 'exteriorColor', 'outerColor', 'colour'];
const SEAT_KEYS = ['seats', 'seatCount', 'seating', 'seat'];
const BRAND_KEYS = ['brand', 'make', 'brandName', 'manufacturer', 'seriesBrand'];

function pick(o: Record<string, unknown>, keys: string[]): unknown {
  const lower = new Map<string, unknown>();
  for (const [k, v] of Object.entries(o)) lower.set(k.toLowerCase(), v);
  for (const key of keys) {
    const direct = o[key];
    if (direct !== undefined && direct !== null && direct !== '') return direct;
    const found = lower.get(key.toLowerCase());
    if (found !== undefined && found !== null && found !== '') return found;
  }
  return undefined;
}

/** Signals that an opaque JSON object is describing a vehicle, not navigation. */
function looksLikeVehicleObject(o: Record<string, unknown>): boolean {
  if (!pick(o, NAME_KEYS)) return false;
  if (typeMatches(o['@type'])) return true;
  let signals = 0;
  for (const group of [PRICE_KEYS, RANGE_KEYS, BATTERY_KEYS, POWER_KEYS, YEAR_KEYS, MILEAGE_KEYS, FUEL_KEYS, VIN_KEYS, IMAGE_KEYS]) {
    if (pick(o, group) !== undefined) signals += 1;
  }
  return signals >= 2;
}

/** Recursively collects vehicle-looking objects from a state blob. */
export function findVehicleObjects(root: unknown, limit = 500): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();

  const visit = (value: unknown, depth: number): void => {
    if (out.length >= limit || depth > 12 || !value || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    const o = value as Record<string, unknown>;
    if (looksLikeVehicleObject(o)) {
      out.push(o);
      return; // Do not descend into a vehicle's own nested objects.
    }
    for (const v of Object.values(o)) {
      if (v && typeof v === 'object') visit(v, depth + 1);
    }
  };

  visit(root, 0);
  return out;
}

/* ------------------------------------------------------------------ */
/* Mapping                                                             */
/* ------------------------------------------------------------------ */

/** Maps a JSON-LD vehicle/product node into loose fields. */
export function fromJsonLdNode(node: Record<string, unknown>, baseUrl: string): LooseVehicleFields | null {
  const offers = (node.offers ?? {}) as Record<string, unknown>;
  const additional = Array.isArray(node.additionalProperty)
    ? (node.additionalProperty as Record<string, unknown>[])
    : [];
  const additionalByName = (re: RegExp): unknown => additional.find((p) => re.test(String(p.name ?? '')))?.value;

  const title = asString(node.name ?? node.model);
  if (!title) return null;

  const price =
    asNumber(offers.price ?? offers.lowPrice ?? offers.highPrice ?? offers.priceSpecification ?? node.price);
  const currency = asString(offers.priceCurrency ?? node.priceCurrency);

  const brandNode = node.brand ?? node.manufacturer;
  const make = asString(brandNode);

  const images = imageList(node.image, node.photo, node.picture);
  const url = asString(node.url ?? node['@id']);
  const fuelType = asString(node.fuelType ?? node.vehicleEngine ?? additionalByName(/fuel|energy|动力/i));

  return {
    title,
    body: asString(node.description) || undefined,
    make: make || undefined,
    model: asString(node.model) || undefined,
    variant: asString(node.vehicleConfiguration ?? node.trim ?? node.version) || undefined,
    modelYear: asString(node.vehicleModelDate ?? node.modelDate ?? node.yearOfManufacture ?? additionalByName(/year|年款/i)) || undefined,
    mileage: asString((node.mileageFromOdometer as Record<string, unknown> | undefined)?.value ?? additionalByName(/mile|里程/i)) || undefined,
    range: asString(node.range ?? node.vehicleRange ?? additionalByName(/range|续航/i)) || undefined,
    battery: asString(additionalByName(/battery|电池/i)) || undefined,
    motorPower: asString(node.vehicleEngine?.toString?.() ?? additionalByName(/power|功率/i)) || undefined,
    transmission: asString(node.vehicleTransmission ?? node.transmission) || undefined,
    bodyStyle: asString(node.bodyType ?? node.vehicleConfiguration) || undefined,
    color: asString(node.color ?? additionalByName(/color|颜色/i)) || undefined,
    seats: asString(node.seatingCapacity ?? node.numberOfSeats) || undefined,
    drivetrain: asString(node.driveWheelConfiguration) || undefined,
    vin: asString(node.vehicleIdentificationNumber) || undefined,
    condition: asString(node.itemCondition ?? offers.itemCondition ?? node.vehicleCondition) || undefined,
    price: price ?? undefined,
    // Currency is carried into the text so normalization derives it from the
    // source's own statement instead of assuming one.
    priceText: price != null ? `${price} ${currency}`.trim() : undefined,
    // The powertrain is stated in one of three places: a dedicated `fuelType`,
    // the structured `category` ("Electric Vehicle"), or the description. All
    // are the page's own words, and the classifier still lets a specific
    // hybrid/petrol claim ("plug-in hybrid") beat the generic "electric" one —
    // a dealership cataloguing a PHEV under an "Electric Vehicle" category is
    // classified PHEV, not waved through as a BEV.
    powertrainText:
      [fuelType, asString(node.category), asString(node.description), asString(node.name ?? node.model)]
        .filter(Boolean)
        .join(' ') || undefined,
    images,
    url: url || undefined,
  };
}

/** Maps a hydration-state object into loose fields. */
export function fromStateObject(o: Record<string, unknown>, baseUrl: string): LooseVehicleFields | null {
  const title = asString(pick(o, NAME_KEYS));
  if (!title) return null;
  // Pages often render a filter/search panel whose placeholders look like vehicle
  // fields ("Make", "Model", "Mileage"). Those are UI labels, not listings.
  const brand = asString(pick(o, BRAND_KEYS));
  const model = asString(pick(o, ['model', 'modelName', 'makeModel', 'series', 'seriesName']));
  const mileage = asString(pick(o, MILEAGE_KEYS));
  const genericUi = new Set(['make', 'model', 'mileage', 'transmission', 'fuel type', 'body type']);
  if (genericUi.has(brand.toLowerCase()) || genericUi.has(model.toLowerCase()) || genericUi.has(mileage.toLowerCase())) {
    return null;
  }

  const titleAlreadyNamesBrand = Boolean(brand) && title.toLowerCase().includes(brand.toLowerCase());
  const titleWithBrand = [asString(pick(o, ['seriesName'])), titleAlreadyNamesBrand ? '' : brand, title]
    .filter(Boolean)
    .join(' ')
    .trim();

  const price = asNumber(pick(o, PRICE_KEYS));
  const currency = asString(pick(o, ['priceCurrency', 'currency', 'priceUnit']));
  const body = asString(pick(o, ['description', 'summary', 'subTitle', 'details'])) || undefined;
  const fuel = asString(pick(o, FUEL_KEYS));

  return {
    title: titleWithBrand || title,
    body,
    make: brand || undefined,
    model: asString(pick(o, ['model', 'modelName', 'makeModel', 'series', 'seriesName'])) || undefined,
    variant: asString(pick(o, ['trim', 'version', 'specName', 'configuration'])) || undefined,
    modelYear: asString(pick(o, YEAR_KEYS)) || undefined,
    mileage: asString(pick(o, MILEAGE_KEYS)) || undefined,
    range: asString(pick(o, RANGE_KEYS)) || undefined,
    battery: asString(pick(o, BATTERY_KEYS)) || undefined,
    motorPower: asString(pick(o, POWER_KEYS)) || undefined,
    transmission: asString(pick(o, TRANS_KEYS)) || undefined,
    bodyStyle: asString(pick(o, BODY_KEYS)) || undefined,
    color: asString(pick(o, COLOR_KEYS)) || undefined,
    seats: asString(pick(o, SEAT_KEYS)) || undefined,
    vin: asString(pick(o, VIN_KEYS)) || undefined,
    condition: asString(pick(o, ['condition', 'conditionType', 'carStatus', 'vehicleCondition'])) || undefined,
    price: price ?? undefined,
    priceText: price != null ? `${price} ${currency}`.trim() : undefined,
    powertrainText: [fuel, titleWithBrand, body].filter(Boolean).join(' ') || undefined,
    images: imageList(pick(o, IMAGE_KEYS)),
    url: asString(pick(o, ['url', 'detailUrl', 'link', 'href', 'jumpUrl'])) || undefined,
  };
}

/** Reads the meta/OpenGraph title and image — the last resort for one page. */
export function fromMetaTags(html: string, baseUrl: string): LooseVehicleFields | null {
  const $ = cheerio.load(html);
  const meta = (name: string): string =>
    (
      $(`meta[property="${name}"]`).attr('content') ||
      $(`meta[name="${name}"]`).attr('content') ||
      ''
    ).trim();

  const title = meta('og:title') || $('title').first().text().trim();
  const description = meta('og:description') || meta('description');
  const image = meta('og:image') || meta('twitter:image');
  if (!title && !image) return null;

  const canonical = $('link[rel="canonical"]').attr('href') || meta('og:url');
  let url: string | undefined;
  try {
    url = canonical ? new URL(canonical, baseUrl).toString() : undefined;
  } catch {
    url = undefined;
  }

  const images: string[] = [];
  if (image) {
    try {
      images.push(new URL(image, baseUrl).toString());
    } catch {
      images.push(image);
    }
  }

  return {
    title: title || undefined,
    body: description || undefined,
    images,
    url,
    priceText: undefined,
    price: undefined,
  };
}

/**
 * Extracts the strongest set of loose vehicle fields from one page.
 *
 * Preference order is JSON-LD → hydration state → meta tags, and the first
 * layer that produces a titled vehicle wins. A listing page can yield several.
 */
export function extractVehiclesFromPage(html: string, pageUrl: string): LooseVehicleFields[] {
  const out: LooseVehicleFields[] = [];

  for (const node of extractJsonLdNodes(html)) {
    const mapped = fromJsonLdNode(node, pageUrl);
    if (mapped) out.push(mapped);
  }
  if (out.length) return resolveLooseImages(dedupeByTitle(out), html, pageUrl);

  const stateObjects: Record<string, unknown>[] = [];
  for (const blob of extractStateBlobs(html)) stateObjects.push(...findVehicleObjects(blob));
  for (const o of stateObjects) {
    const mapped = fromStateObject(o, pageUrl);
    if (mapped) out.push(mapped);
  }
  if (out.length) {
    let found = dedupeByTitle(out);
    // The meta description is the page's own prose. For a single-vehicle page
    // it supplies context the hydration state may omit, especially the currency
    // printed next to the price. Listing pages keep their own candidate text.
    if (found.length === 1) found = [withPageDescription(found[0], html)];
    return resolveLooseImages(found, html, pageUrl);
  }

  const meta = fromMetaTags(html, pageUrl);
  return meta ? resolveLooseImages([meta], html, pageUrl) : [];
}

/** Adds the page's own meta description to a single candidate's source text. */
function withPageDescription(item: LooseVehicleFields, html: string): LooseVehicleFields {
  const $ = cheerio.load(html);
  const description = (
    $('meta[property="og:description"]').attr('content') ||
    $('meta[name="description"]').attr('content') ||
    ''
  ).trim();
  if (!description) return item;
  if ((item.body || '').includes(description)) return item;
  return { ...item, body: [item.body, description].filter(Boolean).join('\n') };
}

/**
 * Repairs relative image paths in framework payloads by matching them against
 * the absolute images the page itself renders. The match is by pathname, so a
 * CDN/media host is never guessed.
 */
function resolveLooseImages(
  items: LooseVehicleFields[],
  html: string,
  pageUrl: string
): LooseVehicleFields[] {
  const pageImages = extractPageImageUrls(html, pageUrl);
  return items.map((item) => ({
    ...item,
    images: [
      ...new Set(
        item.images
          .map((image) => resolveImageAgainstPage(image, pageUrl, pageImages))
          .filter(Boolean)
      ),
    ],
  }));
}

function dedupeByTitle(items: LooseVehicleFields[]): LooseVehicleFields[] {
  const seen = new Set<string>();
  const out: LooseVehicleFields[] = [];
  for (const item of items) {
    const key = `${(item.title || '').toLowerCase()}|${item.price ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
