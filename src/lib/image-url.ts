import * as cheerio from 'cheerio';

/**
 * Image URL helpers shared by the page readers.
 *
 * Next.js serves photos through `/_next/image?url=<encoded source>&w=...`. The
 * optimizer URL is not the photo: the source inside `url=` is. Reading the
 * optimizer URL directly produces a thumbnail-shaped path that some hosts do
 * not even serve, so every image is unwrapped before it is stored.
 */

/** Returns the original image URL behind a Next.js `/_next/image` URL. */
export function unwrapNextImageUrl(raw: string): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  try {
    const url = new URL(value, 'https://next-image.invalid');
    if (url.pathname === '/_next/image') {
      const source = url.searchParams.get('url');
      if (source) return source;
    }
  } catch {
    // Not a URL; the caller will resolve it against the page.
  }
  return value;
}

/**
 * Every absolute image URL the page itself points at, in document order.
 *
 * This is used to repair framework payloads that store a relative path
 * (`uploads/vehicle/old/x.webp`) while rendering it from a separate media host.
 * Matching is by path, never by guessing a hostname.
 */
export function extractPageImageUrls(html: string, pageUrl: string): string[] {
  const $ = cheerio.load(html);
  const out = new Set<string>();

  const add = (value: string | undefined): void => {
    if (!value) return;
    const unwrapped = unwrapNextImageUrl(value);
    try {
      const url = new URL(unwrapped, pageUrl);
      if (url.protocol === 'http:' || url.protocol === 'https:') out.add(url.href);
    } catch {
      // Ignore malformed image attributes.
    }
  };

  const addSrcset = (srcset: string | undefined): void => {
    if (!srcset) return;
    for (const part of srcset.split(',')) {
      const candidate = part.trim().split(/\s+/)[0];
      if (candidate) add(candidate);
    }
  };

  $('meta[property="og:image"], meta[name="twitter:image"]').each((_, el) => {
    add($(el).attr('content'));
  });

  $('img').each((_, el) => {
    const img = $(el);
    add(img.attr('data-src'));
    add(img.attr('data-lazy-src'));
    add(img.attr('data-original'));
    add(img.attr('src'));
    addSrcset(img.attr('srcset'));
    addSrcset(img.attr('data-srcset'));
  });

  $('source[srcset]').each((_, el) => addSrcset($(el).attr('srcset')));

  $('link[rel="preload"][as="image"]').each((_, el) => {
    const link = $(el);
    add(link.attr('href'));
    addSrcset(link.attr('imagesrcset'));
    addSrcset(link.attr('imageSrcSet'));
  });

  return [...out];
}

/**
 * Resolves one image from a page payload.
 *
 * An absolute URL is already authoritative. A relative path is resolved
 * against the page, then matched by pathname to the page's own absolute image
 * URLs. If the page renders the same image from a CDN/media host, the CDN URL
 * wins; otherwise the page-relative resolution is retained.
 */
export function resolveImageAgainstPage(
  raw: string,
  pageUrl: string,
  pageImages: string[] = []
): string {
  const unwrapped = unwrapNextImageUrl(raw);
  if (!unwrapped) return '';

  let resolved: URL;
  try {
    // Relative framework paths belong to the site origin, not to the (often
    // deep) page URL. Matching by pathname against the page's rendered images
    // is what repairs a CDN/media host.
    const base = new URL(pageUrl);
    resolved = new URL(unwrapped, base.origin + '/');
  } catch {
    return '';
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
  if (/^https?:\/\//i.test(unwrapped)) return resolved.href;

  for (const candidate of pageImages) {
    try {
      const url = new URL(candidate);
      if (url.pathname === resolved.pathname) return url.href;
    } catch {
      // Skip a malformed candidate.
    }
  }
  return resolved.href;
}
