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

/** The server-rendered electric-car hub (the public inventory landing page). */
export const EV_HUB_PATH = '/electric-cars-rwanda';

/**
 * Public contact details, mirrored by `public/js/site.js`. They live here too
 * because the server renders vehicle actions and the hub for visitors (and
 * crawlers) that do not run JavaScript.
 */
export const PUBLIC_CONTACT = {
  phoneDisplay: '+250 796 882 681',
  phoneTel: '+250796882681',
  whatsapp: '250796882681',
  email: 'info@derrickmotors.rw',
} as const;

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
 *
 * Only vehicles with a verified RWF retail price are indexable.
 * This prevents vehicles with unknown/foreign currencies from appearing in the sitemap.
 */
export function isIndexable(car: Pick<Car, 'fuel' | 'status' | 'withdrawn' | 'price' | 'source_currency'>): boolean {
  return (
    isElectric(car) &&
    car.status !== 'sold' &&
    !car.withdrawn &&
    (car.price ?? 0) > 0 &&
    (car.source_currency ?? '').toUpperCase() === 'RWF'
  );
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
  { path: EV_HUB_PATH, priority: '0.9' },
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
function vehicleNode(car: Car): Record<string, unknown> {
  const canonical = absoluteUrl(`/car/${car.id}`);
  const image = primaryImage(car);
  const data: Record<string, unknown> = {
    '@type': 'Vehicle',
    '@id': `${canonical}#vehicle`,
    name: car.name || 'Imodoka',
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
  if (car.condition) {
    data.itemCondition = /new/i.test(car.condition) && !/used/i.test(car.condition)
      ? 'https://schema.org/NewCondition'
      : 'https://schema.org/UsedCondition';
  }

  const mileage = Number(String(car.mileage ?? '').replace(/[^\d]/g, ''));
  if (Number.isFinite(mileage) && mileage > 0) {
    data.mileageFromOdometer = { '@type': 'QuantitativeValue', value: mileage, unitCode: 'KMT' };
  }

  const price = Number(car.price);
  const hasVerifiedRwfPrice = price > 0 && (car.source_currency ?? '').toUpperCase() === 'RWF';
  if (hasVerifiedRwfPrice) {
    data.offers = {
      '@type': 'Offer',
      url: canonical,
      price,
      priceCurrency: 'RWF',
      availability: availabilityFor(car),
      seller: { '@type': 'AutoDealer', '@id': `${config.siteUrl}/#dealer`, name: SITE_NAME },
    };
  }

  return data;
}

/** Standalone `Vehicle` document (kept for callers that only need the car). */
export function carJsonLd(car: Car): Record<string, unknown> {
  return { '@context': 'https://schema.org', ...vehicleNode(car) };
}

interface Crumb {
  name: string;
  url: string;
}

function breadcrumbNode(crumbs: Crumb[]): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: crumb.url,
    })),
  };
}

/**
 * A vehicle page describes the car and the trail that led to it. Keeping the
 * breadcrumb in the same graph gives search engines a real hierarchy
 * (Ahabanza → electric cars → this model) instead of a bare product page.
 */
export function carPageJsonLd(car: Car): Record<string, unknown> {
  const name = car.name || 'Imodoka';
  return {
    '@context': 'https://schema.org',
    '@graph': [
      vehicleNode(car),
      breadcrumbNode([
        { name: 'Ahabanza', url: absoluteUrl('/') },
        { name: "Imodoka z'amashanyarazi", url: absoluteUrl(EV_HUB_PATH) },
        { name, url: absoluteUrl(`/car/${car.id}`) },
      ]),
    ],
  };
}

/** Metadata for a public vehicle page. */
export function carMeta(car: Car, opts: { withdrawn?: boolean } = {}): PageMeta {
  const canonical = absoluteUrl(`/car/${car.id}`);
  const price = formatRwf(car.price);
  const category = categoryLabel(car.category);
  const name = car.name || 'Imodoka';

  // A car is only indexable if it has a verified RWF price
  const hasVerifiedRwfPrice = (car.price ?? 0) > 0 && (car.source_currency ?? '').toUpperCase() === 'RWF';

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

  if (!hasVerifiedRwfPrice) {
    // Car exists but lacks verified RWF pricing — serve page with noindex
    const pricePhrase = price ? `${price} RWF` : 'saba igiciro';
    const description = `${name} — ${pricePhrase}. Electric ${category} i Kigali: reba amafoto, ibipimo n'uburyo bwo kuyigura. DERRICK Motors.`;
    return {
      title: `${name} — DERRICK Motors`,
      description,
      canonical,
      image: primaryImage(car),
      robots: 'noindex, follow',
      jsonLd: JSON.stringify(carPageJsonLd(car)).replace(/</g, '\\u003c'),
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
    jsonLd: JSON.stringify(carPageJsonLd(car)).replace(/</g, '\\u003c'),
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

/** Replaces the inner HTML of the element carrying `id`. */
function replaceInner(html: string, id: string, inner: string): string {
  const re = new RegExp(`(<([a-z][a-z0-9]*)\\b[^>]*\\bid="${id}"[^>]*>)[\\s\\S]*?(</\\2>)`, 'i');
  return html.replace(re, (_match, open: string, _tag: string, close: string) => `${open}${inner}${close}`);
}

function removeTag(html: string, id: string): string {
  return html.replace(new RegExp(`\\s*<[^>]*\\bid="${id}"[^>]*>`), '');
}

/** The spec rows shared by the server-rendered page and `public/js/car.js`. */
const CAR_SPEC_LABELS: ReadonlyArray<[keyof Car, string]> = [
  ['year', 'Umwaka'],
  ['fuel', 'Ingufu'],
  ['transmission', 'Transmission'],
  ['mileage', 'Kilometrage'],
  ['range', 'Range'],
  ['battery', 'Batiri'],
  ['body', "Ubwoko bw'umubiri"],
  ['color', 'Ibara'],
  ['condition', 'Imiterere'],
  ['location', 'Aho iherereye'],
  ['brand', 'Brand'],
];

function carSpecValue(car: Car, key: keyof Car): string {
  if (key === 'mileage') {
    const km = String(car.mileage ?? '').replace(/[^\d]/g, '');
    return km && Number(km) > 0 ? `${formatRwf(km)} km` : '';
  }
  const value = car[key];
  return value == null ? '' : String(value);
}

function carSpecsHtml(car: Car): string {
  return CAR_SPEC_LABELS.map(([key, label]) => {
    const value = carSpecValue(car, key);
    return value
      ? `<div class="pd-spec"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`
      : '';
  }).join('');
}

function carCrumbsHtml(car: Car): string {
  const name = car.name || 'Imodoka';
  return (
    '<a href="/">Ahabanza</a><i class="fas fa-chevron-right"></i>' +
    `<a href="${EV_HUB_PATH}">Imodoka z&#39;amashanyarazi</a><i class="fas fa-chevron-right"></i>` +
    `<span>${escapeHtml(name)}</span>`
  );
}

/** One inventory card. Not `.reveal`: these are server-rendered and must be visible without JS. */
function carCardHtml(car: Car): string {
  const name = car.name || 'Imodoka';
  const price = Number(car.price) > 0 ? `${formatRwf(car.price)} <small>RWF</small>` : 'Saba igiciro';
  const specs = [car.year, car.fuel, car.range]
    .filter((value) => value != null && value !== '')
    .map((value) => `<span class="car-spec">${escapeHtml(value)}</span>`)
    .join('');
  return (
    `<a class="car-card" href="/car/${encodeURIComponent(String(car.id))}" aria-label="Reba ${escapeHtml(name)}">` +
      '<div class="car-card-img">' +
        `<span class="car-cat">${escapeHtml(categoryLabel(car.category))}</span>` +
        `<img src="${escapeHtml(primaryImage(car))}" alt="${escapeHtml(name)}" loading="lazy" decoding="async">` +
      '</div>' +
      '<div class="car-body">' +
        `<h3 class="car-name">${escapeHtml(name)}</h3>` +
        `<div class="car-specs">${specs}</div>` +
        '<div class="car-price-meta">' +
          `<div class="car-price">${price}</div>` +
          (Number(car.price) > 0
            ? '<div class="car-trust"><i class="fas fa-circle-check"></i> Igiciro kirimo imisoro</div>'
            : '') +
        '</div>' +
        '<div class="car-card-cta"><span class="btn btn-view">Reba birambuye <i class="fas fa-arrow-right"></i></span></div>' +
      '</div>' +
    '</a>'
  );
}

function carWhatsAppUrl(car: Car): string {
  const price = Number(car.price) > 0 ? `${formatRwf(car.price)} RWF` : 'saba igiciro';
  const text = `Muraho DERRICK Motors! Nifuza ${car.name || 'iyi modoka'} (${price}).`;
  return `https://wa.me/${PUBLIC_CONTACT.whatsapp}?text=${encodeURIComponent(text)}`;
}

export interface CarPageExtras {
  /** Present for a known, non-withdrawn car; enables server-rendered body content. */
  car?: Car;
  /** Other public cars to link to; empty or omitted hides the related section. */
  related?: Car[];
}

function renderCarBody(out: string, car: Car, related: Car[]): string {
  const price = Number(car.price) > 0;
  const priceLabel = price ? `${formatRwf(car.price)} RWF` : 'Saba igiciro';
  const category = categoryLabel(car.category);
  const name = car.name || 'Imodoka';

  out = out.replace(/(<div class="pd-grid" id="pdContent")\s+hidden/, '$1');
  out = replaceInner(out, 'pdCrumbs', carCrumbsHtml(car));
  out = replaceInner(out, 'pdCat', escapeHtml(category));
  out = replaceInner(out, 'pdPrice', `${escapeHtml(priceLabel)} <small>· ${escapeHtml(category)}</small>`);
  out = replaceInner(out, 'pdSpecs', carSpecsHtml(car));
  out = replaceInner(out, 'pdDesc', car.description ? escapeHtml(car.description) : '');
  if (!price) out = replaceInner(out, 'pdTrust', '');
  out = replaceTagAttr(out, 'pdMainImg', 'src', primaryImage(car));
  out = replaceTagAttr(out, 'pdMainImg', 'alt', name);
  out = replaceTagAttr(out, 'pdRequest', 'href', `/contact?car=${encodeURIComponent(String(car.id))}&intent=request`);
  out = replaceTagAttr(out, 'pdTestDrive', 'href', `/contact?car=${encodeURIComponent(String(car.id))}&intent=testdrive`);
  out = replaceTagAttr(out, 'pdWhatsApp', 'href', carWhatsAppUrl(car));

  if (related.length > 0) {
    out = out.replace(/(<section[^>]*\bid="pdRelated"[^>]*?)\s+hidden/, '$1');
    out = replaceInner(out, 'pdRelatedGrid', related.map(carCardHtml).join(''));
  }

  return out;
}

/**
 * Fills the static `car.html` shell with per-vehicle metadata and, for a live
 * listing, the same specs and calls to action the client script renders.
 *
 * The shell stays a normal static file; this only rewrites the tags that carry
 * an id (`pdTitle`, `pdDescription`, `pdCanonical`, `pdOg*`, `pdTw*`). If a tag
 * is missing the page still renders — a lost meta tag must never 500 a page.
 */
export function renderCarPage(html: string, meta: PageMeta, extras: CarPageExtras = {}): string {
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

  // A withdrawn or unknown listing keeps the body hidden; car.js shows the
  // matching notice. A live or sold listing gets real content in the HTML.
  if (extras.car && meta.robots.startsWith('index')) {
    out = renderCarBody(out, extras.car, extras.related ?? []);
  }

  const json = meta.jsonLd ?? '';
  out = out.replace(
    /<script type="application\/ld\+json" id="pdJsonLd">[\s\S]*?<\/script>/,
    () => `<script type="application/ld+json" id="pdJsonLd">${json}</script>`
  );

  return out;
}

/**
 * Questions answered on the hub. The visible FAQ and the FAQPage structured
 * data are generated from this one list, so they cannot drift apart. Each
 * answer restates something the site can actually stand behind: no invented
 * waiting times, approval rates or charging-station counts.
 */
export const EV_HUB_FAQS: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: "Ni izihe modoka z'amashanyarazi zihari kuri DERRICK Motors?",
    answer:
      "Imodoka zihari ziri kuri iyi page, hamwe n'igiciro, umwaka, range na bateri. Urutonde ruvugururwa uko imodoka nshya zinjira cyangwa izindi zikavanwa.",
  },
  {
    question: 'Nshobora kwishyura buhoro buhoro?',
    answer:
      "Reba page y'Ubwishyu kuri /financing. Uburyo bwo kwishyura buboneka ku modoka runaka, kandi kwemezwa n'inyandiko birasabwa mbere yo kugura.",
  },
  {
    question: 'Nshobora kugira test drive?',
    answer:
      "Yego. Kuri page ya buri modoka kanda \"SABA TEST DRIVE\" cyangwa utwandikire kuri /contact. Turakwisubiza mu masaha 24.",
  },
  {
    question: "Imodoka z'amashanyarazi zishyuza gute?",
    answer:
      "Reba page ya EV Charging kuri /charging urebe ibikoresho bihari. Mbere yo kugura, emeza ko hari uburyo bwo kwishyuza hafi yawe cyangwa aho ukorera.",
  },
  {
    question: 'Muri hehe kandi mufungura ryari?',
    answer:
      'Turi i Kigali — Kicukiro. Dukorera Mon–Sat, 8–18. Hamagara +250 796 882 681 cyangwa ujye kuri /contact.',
  },
];

const EV_HUB_TITLE = "Electric cars mu Rwanda — ibiciro n'izihari | DERRICK Motors";
const EV_HUB_DESCRIPTION =
  "Reba imodoka z'amashanyarazi zihari kuri DERRICK Motors i Kigali. Gereranya ibiciro, range na bateri, hanyuma usabe test drive cyangwa uvugishe itsinda ryacu.";

function dealerNode(): Record<string, unknown> {
  return {
    '@type': 'AutoDealer',
    '@id': `${config.siteUrl}/#dealer`,
    name: SITE_NAME,
    url: absoluteUrl('/'),
    telephone: PUBLIC_CONTACT.phoneTel,
    email: PUBLIC_CONTACT.email,
    image: absoluteUrl('/images/og-image.png'),
    logo: absoluteUrl('/images/logo-mark.png'),
    address: {
      '@type': 'PostalAddress',
      addressLocality: 'Kigali',
      addressRegion: 'Kicukiro',
      addressCountry: 'RW',
    },
    openingHours: 'Mo-Sa 08:00-18:00',
    areaServed: 'Rwanda',
    sameAs: ['https://www.tiktok.com/@derrick_motors'],
    contactPoint: {
      '@type': 'ContactPoint',
      telephone: PUBLIC_CONTACT.phoneTel,
      contactType: 'sales',
      areaServed: 'RW',
      availableLanguage: ['rw', 'en'],
    },
  };
}

function websiteNode(): Record<string, unknown> {
  return {
    '@type': 'WebSite',
    '@id': `${config.siteUrl}/#website`,
    url: absoluteUrl('/'),
    name: SITE_NAME,
    inLanguage: 'rw',
    publisher: { '@id': `${config.siteUrl}/#dealer` },
  };
}

/** Structured data for the hub: the page, the live inventory and its FAQ. */
export function evHubJsonLd(cars: Car[]): Record<string, unknown> {
  const url = absoluteUrl(EV_HUB_PATH);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      websiteNode(),
      dealerNode(),
      {
        '@type': 'CollectionPage',
        '@id': `${url}#page`,
        url,
        name: EV_HUB_TITLE,
        description: EV_HUB_DESCRIPTION,
        inLanguage: 'rw',
        isPartOf: { '@id': `${config.siteUrl}/#website` },
        about: { '@id': `${config.siteUrl}/#dealer` },
        mainEntity: { '@id': `${url}#inventory` },
      },
      {
        '@type': 'ItemList',
        '@id': `${url}#inventory`,
        numberOfItems: cars.length,
        itemListElement: cars.map((car, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          url: absoluteUrl(`/car/${car.id}`),
          name: car.name || 'Imodoka',
        })),
      },
      breadcrumbNode([
        { name: 'Ahabanza', url: absoluteUrl('/') },
        { name: "Imodoka z'amashanyarazi", url },
      ]),
      {
        '@type': 'FAQPage',
        '@id': `${url}#faq`,
        mainEntity: EV_HUB_FAQS.map((faq) => ({
          '@type': 'Question',
          name: faq.question,
          acceptedAnswer: { '@type': 'Answer', text: faq.answer },
        })),
      },
    ],
  };
}

/** Metadata for the server-rendered electric-car hub. */
export function evHubMeta(cars: Car[]): PageMeta {
  return {
    title: EV_HUB_TITLE,
    description: EV_HUB_DESCRIPTION,
    canonical: absoluteUrl(EV_HUB_PATH),
    image: absoluteUrl('/images/og-image.png'),
    robots: 'index, follow',
    jsonLd: JSON.stringify(evHubJsonLd(cars)).replace(/</g, '\\u003c'),
    heading: 'Electric cars mu Rwanda',
  };
}

function evHubFaqHtml(): string {
  return EV_HUB_FAQS.map(
    (faq, index) =>
      `<details class="faq-item"${index === 0 ? ' open' : ''}>` +
        `<summary>${escapeHtml(faq.question)}</summary>` +
        `<p>${escapeHtml(faq.answer)}</p>` +
      '</details>'
  ).join('');
}

/**
 * Fills the static `ev-hub.html` shell with metadata, the live inventory and
 * the FAQ. Keeping the shell static preserves the shared header/footer while
 * the inventory is always current.
 */
export function renderEvHubPage(html: string, meta: PageMeta, cars: Car[]): string {
  let out = html.replace(
    /<title[^>]*>[\s\S]*?<\/title>/,
    () => `<title id="evTitle">${escapeHtml(meta.title)}</title>`
  );

  out = replaceTagAttr(out, 'evDescription', 'content', meta.description);
  out = replaceTagAttr(out, 'evRobots', 'content', meta.robots);
  out = replaceTagAttr(out, 'evCanonical', 'href', meta.canonical);
  out = replaceTagAttr(out, 'evOgTitle', 'content', meta.title);
  out = replaceTagAttr(out, 'evOgDescription', 'content', meta.description);
  out = replaceTagAttr(out, 'evOgUrl', 'content', meta.canonical);
  out = replaceTagAttr(out, 'evOgImage', 'content', meta.image);
  out = replaceTagAttr(out, 'evTwTitle', 'content', meta.title);
  out = replaceTagAttr(out, 'evTwDescription', 'content', meta.description);
  out = replaceTagAttr(out, 'evTwImage', 'content', meta.image);

  const count = cars.length === 0 ? 'Nta modoka ihari' : `${cars.length} ${cars.length === 1 ? 'imodoka ihari' : 'imodoka zihari'}`;
  out = replaceInner(out, 'evCount', escapeHtml(count));
  out = replaceInner(
    out,
    'evInventory',
    cars.length > 0
      ? cars.map(carCardHtml).join('')
      : '<div class="empty-state"><i class="fas fa-car" aria-hidden="true"></i><p>Nta modoka zihari ubu. Twandikire kumenya igihe izindi zizaza.</p></div>'
  );
  out = replaceInner(out, 'evFaq', evHubFaqHtml());

  const json = meta.jsonLd ?? '';
  out = out.replace(
    /<script type="application\/ld\+json" id="evJsonLd">[\s\S]*?<\/script>/,
    () => `<script type="application/ld+json" id="evJsonLd">${json}</script>`
  );

  return out;
}
