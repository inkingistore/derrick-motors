import type {
  DiscoveryFetchOptions,
  DiscoverySourceAdapter,
  SearchCapability,
  SourceSnapshot,
} from '../types.js';
import { emptySnapshot, externalIdFrom } from './shared.js';
import { assembleCandidate } from '../normalize.js';
import type { ScrapedCar } from '../../../services/scraper.js';

/**
 * Manual Scrape Import Adapter.
 *
 * This adapter does not crawl websites. Instead, it accepts pre-scraped
 * vehicle data (from the legacy /api/scrape/scan flow) and converts it
 * into Discovery candidates. The administrator reviews the scan results,
 * selects vehicles to import, and the server re-fetches each URL through
 * this adapter to build drafts in the Discovery pipeline.
 *
 * This ensures:
 *  - Every imported vehicle goes through the same validation, duplicate
 *    detection, and approval gates as any other Discovery source.
 *  - Source price and currency are preserved (never silently converted to RWF).
 *  - Only BEV-eligible vehicles can reach the public catalog.
 *  - Images are downloaded and stored locally via the shared image pipeline.
 */
export const manualScrapeAdapter: DiscoverySourceAdapter = {
  key: 'manual-scrape',
  displayName: 'Manual Scrape Import',
  kind: 'manual',
  tier: 'candidate',
  baseUrl: '',
  language: 'en',
  country: null,
  accessMode: 'manual-url',
  robotsPolicy: 'manual-only',
  licenseNote: 'Vehicles imported by administrator from pre-scanned listings. Source terms apply.',
  accessNote:
    'Accepts pre-scraped vehicle data from administrator-initiated scans. Each URL is re-fetched to verify robots.txt compliance and extract fresh data.',

  isConfigured(): boolean {
    return true;
  },

  capabilities: {
    acceptsPreScrapedData: true,
    requiresReFetch: true,
  },

  /**
   * This adapter does not run scheduled discovery passes.
   * It only responds to explicit administrator imports via fetchUrls().
   */
  async fetchSnapshot(_options: DiscoveryFetchOptions): Promise<SourceSnapshot> {
    return emptySnapshot('Manual scrape import does not run scheduled passes. Use the admin UI to scan and import specific URLs.');
  },

  /**
   * Search is not supported for this adapter — it only imports URLs
   * the administrator explicitly selected after a scan.
   */
  search: {
    mode: 'none',
    verifiedOn: null,
    verificationNote: 'Manual scrape import does not support keyword search. Scan a URL first, then import selected vehicles.',
  } as SearchCapability,

  /**
   * Reads specific listing URLs chosen by the administrator.
   *
   * This is called from /api/discovery/search/import. The server re-fetches
   * each URL through the normal fetch layer (respecting robots.txt), then
   * extracts vehicle data using the same structured extraction as other sources.
   */
  async fetchUrls(urls: string[], options: DiscoveryFetchOptions): Promise<SourceSnapshot> {
    const errors: SourceSnapshot['errors'] = [];
    const candidates: SourceSnapshot['candidates'] = [];
    let httpRequests = 0;

    // Re-fetch each URL to ensure we have fresh, robots-compliant data
    for (const url of urls) {
      if (candidates.length >= options.maxRecords) break;

      try {
        const { fetchText } = await import('../../../lib/fetch-html.js');
        const fetchResult = await fetchText(url);
        const html = fetchResult.text ?? '';
        if (!fetchResult.ok) {
          throw new Error(fetchResult.error ?? 'Fetch failed');
        }
        httpRequests += 1;

        const { extractVehiclesFromPage } = await import('../structured.js');
        const fields = extractVehiclesFromPage(html, url);

        for (const loose of fields) {
          if (candidates.length >= options.maxRecords) break;

          const resolvedUrl = loose.url ? new URL(loose.url, url).href : url;
          const images = loose.images.map((u: string) => new URL(u, url).href).filter((u: string) => /^https?:/i.test(u));

          const { candidate } = assembleCandidate({
            sourceKey: 'manual-scrape',
            sourceName: 'Manual Scrape Import',
            sourceUrl: resolvedUrl,
            externalId: externalIdFrom(resolvedUrl),
            title: loose.title ?? null,
            body: loose.body ?? null,
            make: loose.make,
            model: loose.model,
            variant: loose.variant,
            modelYear: loose.modelYear,
            mileage: loose.mileage,
            battery: loose.battery,
            range: loose.range,
            motorPower: loose.motorPower,
            transmission: loose.transmission,
            bodyStyle: loose.bodyStyle,
            color: loose.color,
            interiorColor: loose.interiorColor,
            seats: loose.seats,
            drivetrain: loose.drivetrain,
            condition: null,
            charging: loose.charging,
            price: loose.price,
            priceText: loose.priceText,
            powertrainText: loose.powertrainText,
            availabilityText: loose.availabilityText,
            vin: loose.vin,
            images,
          });

          if (!candidate.make && !candidate.model) {
            errors.push({
              stage: 'normalize',
              message: `Could not identify a make or model on ${resolvedUrl}`,
              sourceUrl: resolvedUrl,
              blocked: false,
            });
            continue;
          }

          candidates.push(candidate);
        }
      } catch (err) {
        errors.push({
          stage: 'fetch',
          message: `Failed to re-fetch ${url}: ${(err as Error).message}`,
          sourceUrl: url,
          blocked: false,
        });
      }
    }

    return {
      candidates,
      errors,
      httpRequests,
      skipped: 0,
      note: candidates.length ? null : 'No vehicle data could be extracted from the provided URLs.',
    };
  },
};

/**
 * Converts a pre-scraped ScrapedCar directly into a DiscoveredCandidate
 * without re-fetching. Used when the administrator has already scanned
 * and reviewed the data, and we want to avoid a second network round-trip.
 *
 * This is used internally by the import flow to create drafts from
 * scan results the admin has already seen.
 */
export function scrapedCarToCandidate(scraped: ScrapedCar): ReturnType<typeof assembleCandidate> {
  const url = scraped.url ?? '';
  const images = [
    scraped.image,
    ...(Array.isArray(scraped.gallery) ? scraped.gallery : []),
  ].filter((u): u is string => typeof u === 'string' && u.trim().length > 0);

  // Build a combined text for powertrain classification
  const powertrainText = [
    scraped.fuel,
    scraped.transmission,
    scraped.body,
    scraped.notes,
  ].filter(Boolean).join(' ');

  const { candidate } = assembleCandidate({
    sourceKey: 'manual-scrape',
    sourceName: 'Manual Scrape Import',
    sourceUrl: url,
    externalId: externalIdFrom(url),
    title: scraped.name,
    body: [scraped.notes, scraped.fuel, scraped.transmission, scraped.body].filter(Boolean).join(' '),
    make: scraped.brand,
    model: null, // Will be inferred from title via splitTitle
    variant: null,
    modelYear: scraped.year ? Number(scraped.year) : null,
    mileage: scraped.mileage,
    battery: scraped.battery,
    range: scraped.range,
    motorPower: null,
    transmission: scraped.transmission,
    bodyStyle: scraped.body,
    color: null,
    interiorColor: null,
    seats: null,
    drivetrain: null,
    condition: null,
    charging: null,
    price: scraped.price,
    priceText: scraped.currency ? `${scraped.price} ${scraped.currency}` : String(scraped.price),
    powertrainText,
    availabilityText: null,
    vin: null,
    images: images.map((u: string) => new URL(u, url).href).filter((u: string) => /^https?:/i.test(u)),
  });

  return { candidate, language: 'en' };
}