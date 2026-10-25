import { config } from '../config';
import type { Car } from '../types';

/**
 * Public SEO surface: sitemap, canonical URLs and per-vehicle page metadata.
 *
 * Everything here is derived from a `cars` row and `config.siteUrl`. Nothing
 * invents data: a field that is absent on the listing is simply left out of the
 * structured data, and a listing without a positive price gets no `offers`
 * (it is shown as "price on request" instead of a made-up price).
 *
 * The canonical host is `config.siteUrl` (`https://www.derrickmotors.rw`). The
 * apex redirects to www, so every URL emitted here must use the www host.
 */

export const SITE_NAME = 'DERRICK Motors';

/** Absolute URL for a site path (`/car/13` -> `https://www.derrickmotors.rw/car/13`). */
export function absoluteUrl(pathname = '/'): string {
  const p = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${config.siteUrl}${p}`;
}

/** A listing appears in the public catalog only when it is a battery-electric car. */
export function isElectric(car: Pick<Car, 'fuel'>): boolean {
  return /electric/i.test(String(car.fuel || ''));
}

/**
 * A page belongs in the sitemap when it is public, still offered and not a
 * withdrawn model (OD-14). Sold cars keep their URL and detail page, but are
 * not advertised in the sitemap.
 */
export function isIndexable(car: Pick<Car, 'fuel' | 'status' | 'withdrawn'>): boolean {
  return isElectric(car) && car.status !== 'sold' && !car.withdrawn;
}

const CATEGORY_LABELS: Record<string, string> = {
  city: 'umujyi',
  sedan: 'sedan',
  suv: 'SUV',
  pickup: 'pickup',
  hatchback: 'hatchback',
  mpv: 'MPV',
  van: 'van',
  bus: 'bisi',
  truck: "imodoka y'ibintu",
};

export function categoryLabel(category: unknown): string {
  const key = String(category || '').toLowerCase();
  return CATEGORY_LABELS[key] || String(category || 'imodoka').toUpperCase();
}

/** `27500000` -> `27.500.000` (the site's own RWF formatting). */
export function formatRwf(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** The listing's main photo, falling back to its first gallery image. */
export function primaryImage(car: Pick<Car, 'image' | 'gallery'>): string {
  const gallery = Array.isArray(car.gallery) ? car.gallery.find((g) => Boolean(g)) : undefined;
  return absoluteImage(car.image || gallery);
}

/** Absolute image URL; falls back to the site's own 1200x630 social image. */
export function absoluteImage(src: unknown): string {
  const s = String(src ?? '').trim();
  if (!s) return absoluteUrl('/images/og-image.png');
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return `https:${s}`;
  return absoluteUrl(s.startsWith('/') ? s : `/${s}`);
}

/** The stable public pages, in sitemap order. */
export const STATIC_PAGES: ReadonlyArray<{ path: string; priority: string }> = [
  { path: '/', priority: '1.0' },
  { path: '/financing', priority: '0.7' },
  { path: '/contact', priority: '0.7' },
  { path: '/charging', priority: '0.6' },
  { path: '/amabwiriza', priority: '0.4' },
];

/**
 * The sitemap. `lastmod` is deliberately omitted: the database has no reliable
 * per-listing modification time (only `cars.data`, a JSON document), and an
 * invented date would tell Google something untrue.
 */
export function sitemapXml(cars: Car[]): string {
  const urls: string[] = STATIC_PAGES.map(
    (page) =>
      `  <url>\n    <loc>${escapeXml(absoluteUrl(page.path))}</loc>\n    <priority>${page.priority}</priority>\n  </url>`
  );

  for (const car of cars) {
    urls.push(
      `  <url>\n    <loc>${escapeXml(absoluteUrl(`/car/${car.id}`))}</loc>\n    <priority>0.8</priority>\n  </url>`
    );
  }

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    `${urls.join('\n')}\n` +
    '</urlset>\n'
  );
}

/** `robots.txt`, pointing at the www sitemap. */
export function robotsTxt(): string {
  return ['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /api/', '', `Sitemap: ${absoluteUrl('/sitemap.xml')}`, ''].join(
    '\n'
  );
}

export interface PageMeta {
  title: string;
  description: string;
  /** Canonical URL; an empty string removes the canonical link (404 pages). */
  canonical: string;
  image: string;
  robots: string;
  jsonLd: string | null;
  /** Server-rendered text for the page's headline (empty pages hide it anyway). */
  heading: string;
}

function availabilityFor(car: Car): string {
  if (car.status === 'reserved') return 'https://schema.org/LimitedAvailability';
  if (car.status === 'sold') return 'https://schema.org/SoldOut';
  return 'https://schema.org/InStock';
}

/**
 * Structured data for one vehicle. Only fields the listing actually carries are
 * emitted; the `offers` block is omitted entirely when the price is not positive
 * so a missing price is never published as "0 RWF".
 */
export function carJsonLd(car: Car): Record<string, unknown> {
  const canonical = absoluteUrl(`/car/${car.id}`);
  const image = primaryImage(car);
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Vehicle',
    name: car.name,
    url: canonical,
    image: [image],
  };

  if (car.brand) data.brand = { '@type': 'Brand', name: car.brand };
  if (Number(car.year) > 0) data.vehicleModelDate = String(car.year);
  if (car.fuel) data.fuelType = car.fuel;
  const bodyType = car.body || (car.category ? categoryLabel(car.category) : '');
  if (bodyType) data.bodyType = bodyType;
  if (car.color) data.color = car.color;
  if (car.transmission) data.vehicleTransmission = car.transmission;

  const mileage = Number(String(car.mileage ?? '').replace(/[^\d]/g, ''));
  if (Number.isFinite(mileage) && mileage > 0) {
    data.mileageFromOdometer = { '@type': 'QuantitativeValue', value: mileage, unitCode: 'KMT' };
  }

  const price = Number(car.price);
  if (Number.isFinite(price) && price > 0) {
    data.offers = {
      '@type': 'Offer',
      url: canonical,
      price,
      priceCurrency: 'RWF',
      availability: availabilityFor(car),
      seller: { '@type': 'AutoDealer', name: SITE_NAME },
    };
  }

  return data;
}

/** Metadata for a public vehicle page. */
export function carMeta(car: Car, opts: { withdrawn?: boolean } = {}): PageMeta {
  const canonical = absoluteUrl(`/car/${car.id}`);
  const price = formatRwf(car.price);
  const category = categoryLabel(car.category);
  const name = car.name || 'Imodoka';

  if (opts.withdrawn) {
    return {
      title: `${name} — DERRICK Motors`,
      description: `${name} ntabwo ikiri ku rutonde rwa DERRICK Motors. Reba izindi electric cars zihari i Kigali.`,
      canonical,
      image: primaryImage(car),
      robots: 'noindex, follow',
      jsonLd: null,
      heading: name,
    };
  }

  const pricePhrase = price ? `${price} RWF` : 'saba igiciro';
  const description = `${name} — ${pricePhrase}. Electric ${category} i Kigali: reba amafoto, ibipimo n'uburyo bwo kuyigura. DERRICK Motors.`;

  return {
    title: `${name} — DERRICK Motors`,
    description,
    canonical,
    image: primaryImage(car),
    robots: 'index, follow',
    jsonLd: JSON.stringify(carJsonLd(car)).replace(/</g, '\\u003c'),
    heading: name,
  };
}

/** Metadata for an unknown / non-public / invalid vehicle URL (served with 404). */
export function notFoundMeta(): PageMeta {
  return {
    title: 'Imodoka ntabonetse — DERRICK Motors',
    description: 'Iyi modoka ntabonetse kuri DERRICK Motors. Reba izindi electric cars zihari i Kigali.',
    canonical: '',
    image: absoluteUrl('/images/og-image.png'),
    robots: 'noindex, follow',
    jsonLd: null,
    heading: '',
  };
}

function replaceTagAttr(html: string, id: string, attr: string, value: string): string {
  const tag = html.match(new RegExp(`<[^>]*\\bid="${id}"[^>]*>`));
  if (!tag) return html;
  const updated = tag[0].replace(new RegExp(`\\b${attr}="[^"]*"`), `${attr}="${escapeHtml(value)}"`);
  return html.replace(tag[0], () => updated);
}

function removeTag(html: string, id: string): string {
  return html.replace(new RegExp(`\\s*<[^>]*\\bid="${id}"[^>]*>`), '');
}

/**
 * Fills the static `car.html` shell with per-vehicle metadata.
 *
 * The shell stays a normal static file; this only rewrites the tags that carry
 * an id (`pdTitle`, `pdDescription`, `pdCanonical`, `pdOg*`, `pdTw*`). If a tag
 * is missing the page still renders — a lost meta tag must never 500 a page.
 */
export function renderCarPage(html: string, meta: PageMeta): string {
  let out = html.replace(
    /<title[^>]*>[\s\S]*?<\/title>/,
    () => `<title id="pdTitle">${escapeHtml(meta.title)}</title>`
  );

  out = replaceTagAttr(out, 'pdDescription', 'content', meta.description);
  out = replaceTagAttr(out, 'pdRobots', 'content', meta.robots);
  out = replaceTagAttr(out, 'pdOgTitle', 'content', meta.title);
  out = replaceTagAttr(out, 'pdOgDescription', 'content', meta.description);
  out = replaceTagAttr(out, 'pdOgImage', 'content', meta.image);
  out = replaceTagAttr(out, 'pdTwTitle', 'content', meta.title);
  out = replaceTagAttr(out, 'pdTwDescription', 'content', meta.description);
  out = replaceTagAttr(out, 'pdTwImage', 'content', meta.image);
  out = replaceTagAttr(out, 'pdOgUrl', 'content', meta.canonical || config.siteUrl);

  if (meta.canonical) {
    out = replaceTagAttr(out, 'pdCanonical', 'href', meta.canonical);
  } else {
    out = removeTag(out, 'pdCanonical');
  }

  out = out.replace(
    /(<h1 id="pdName">)[\s\S]*?(<\/h1>)/,
    (_match, open: string, close: string) => `${open}${escapeHtml(meta.heading)}${close}`
  );

  const json = meta.jsonLd ?? '';
  out = out.replace(
    /<script type="application\/ld\+json" id="pdJsonLd">[\s\S]*?<\/script>/,
    () => `<script type="application/ld+json" id="pdJsonLd">${json}</script>`
  );

  return out;
}
