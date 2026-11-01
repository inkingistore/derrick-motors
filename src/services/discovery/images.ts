import sharp from 'sharp';
import { config } from '../../config';
import { fetchBinary } from '../../lib/fetch-html';
import { resizeToWidth } from '../../lib/resize';
import { storeUpload } from '../../lib/storage';
import type { DiscoveredCandidate } from './types';

/**
 * Image handling.
 *
 * Three rules, in order of importance:
 *
 *  1. **Permission first.** Images are only downloaded when the global switch is
 *     on *and* the source is marked as permitting reuse. The default is not to
 *     download, and a source that does not permit reuse never gets its images
 *     fetched — the URL is kept for the administrator to look at, nothing more.
 *  2. **Validate, never trust.** The bytes are re-checked with sharp before
 *     storage, so a `.jpg` URL that actually returns an SVG, an HTML error page
 *     or a decompression bomb is rejected rather than published.
 *  3. **Failure is per image.** One dead image costs one image; the vehicle's
 *     other facts still import.
 *
 * Storing a permitted local copy is preferred over hotlinking, so the public
 * site does not depend on a third party's uptime, referrer policy or later
 * decision to remove the file.
 */

export interface ImageImportResult {
  /** Display-ready URLs: our stored copies, or the source URLs when not stored. */
  urls: string[];
  /** True when the URLs above are copies this deployment owns. */
  stored: boolean;
  storedCount: number;
  attribution: string | null;
  errors: string[];
}

const ACCEPTED_FORMATS = new Set(['jpeg', 'jpg', 'png', 'webp', 'avif', 'gif']);

/** Cap on the decoded pixel count, to refuse decompression bombs. */
const MAX_PIXELS = 80_000_000;

export interface ImageImportOptions {
  /** Whether this source permits reuse of its images. */
  allowReuse: boolean;
  /** Human-readable source name, for the attribution line. */
  sourceName: string;
  /** The listing page, so attribution points at the page, not a bare file. */
  sourceUrl: string;
  counter?: { count: number };
}

/**
 * Prepares the image list for a candidate.
 *
 * Returns the source URLs (with attribution) when reuse is not permitted, and
 * stored copies when it is. Either way `stored` tells the caller whether these
 * URLs may be shown publicly.
 */
export async function importCandidateImages(
  candidate: DiscoveredCandidate,
  options: ImageImportOptions
): Promise<ImageImportResult> {
  const sourceUrls = (candidate.images ?? []).filter((u) => typeof u === 'string' && u.trim());
  const attribution = `Images: ${options.sourceName} — ${options.sourceUrl}`;

  if (!sourceUrls.length) {
    return { urls: [], stored: false, storedCount: 0, attribution: null, errors: [] };
  }

  if (!config.discovery.allowImageDownload || !options.allowReuse) {
    // Reference-only. The administrator can see the listing's images and decide
    // whether to upload their own; nothing is copied and nothing is hotlinked.
    return {
      urls: sourceUrls.slice(0, config.discovery.imageMaxCount),
      stored: false,
      storedCount: 0,
      attribution,
      errors: [],
    };
  }

  const stored: string[] = [];
  const errors: string[] = [];

  // Download and store in small parallel batches. A sequential loop makes a
  // 15-image listing take long enough that the admin import looks stuck; four
  // in flight keeps the request responsive without overwhelming the source or
  // the storage backend.
  const urlsToProcess = sourceUrls.slice(0, config.discovery.imageMaxCount);
  const batchSize = 4;
  for (let i = 0; i < urlsToProcess.length; i += batchSize) {
    const batch = urlsToProcess.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (url) => {
        try {
          const fetched = await fetchBinary(url, { counter: options.counter, maxBytes: config.discovery.imageMaxBytes });
          if (!fetched.ok || !fetched.buffer) {
            return { ref: null, error: `${url}: ${fetched.error ?? 'download failed'}` };
          }

          const meta = await sharp(fetched.buffer, { failOn: 'none' }).metadata();
          const format = (meta.format ?? '').toLowerCase();
          if (!ACCEPTED_FORMATS.has(format)) {
            return { ref: null, error: `${url}: rejected format ${format || 'unknown'}` };
          }
          if ((meta.width ?? 0) * (meta.height ?? 0) > MAX_PIXELS) {
            return { ref: null, error: `${url}: image too large (${meta.width}x${meta.height})` };
          }

          // Downscale to a web-friendly width; composition is never changed.
          const resized = await resizeToWidth(fetched.buffer, 1600);
          const buffer = resized?.buffer ?? fetched.buffer;
          const ext = resized?.ext ?? (format === 'jpeg' ? 'jpg' : format);
          const mime = resized?.mimetype ?? `image/${format === 'jpg' ? 'jpeg' : format}`;

          const ref = await storeUpload({ originalname: `discovery.${ext}`, buffer, mimetype: mime }, 'car');
          return { ref, error: null };
        } catch (err) {
          // Never fatal: a broken image must not lose the vehicle.
          return { ref: null, error: `${url}: ${(err as Error).message}` };
        }
      })
    );

    for (const result of batchResults) {
      if (result.ref) stored.push(result.ref);
      if (result.error) errors.push(result.error);
    }
  }

  if (stored.length) {
    return { urls: stored, stored: true, storedCount: stored.length, attribution, errors };
  }

  // Nothing could be stored. Fall back to reference-only rather than failing.
  return {
    urls: sourceUrls.slice(0, config.discovery.imageMaxCount),
    stored: false,
    storedCount: 0,
    attribution,
    errors,
  };
}
