import { sql } from './connection';

/**
 * Sites the administrator has scraped cars from.
 *
 * One row per website, identified by its hostname (`www.carsm.com` → `carsm.com`).
 * The point is small and specific: learning that a site works should not be lost
 * the moment the URL is closed, so a site that produced cars is remembered by
 * name, with when it was last used and how much it has yielded.
 *
 * Two things this deliberately does *not* do:
 *
 *  - It is not a claim about the site's inventory, its ownership or its
 *    permission. It records only what this administrator did.
 *  - A site is remembered from `source_url` — the page a car was actually listed
 *    on — and never from an image URL. Those point at image CDNs and stock-photo
 *    hosts, which are not sites anyone scrapes.
 */

export interface ScrapedSite {
  id: number;
  host: string;
  firstSeenAt: string;
  lastSeenAt: string;
  /** Cars imported from this site in total. */
  carCount: number;
  /** Attempts that reached the site and returned car listings. */
  scans: number;
  /** Cars the last scan found, whether or not they were imported. */
  found: number;
  /** How this row came to exist. */
  origin: 'scrape' | 'backfill';
}

interface HistoryRow {
  id: number;
  data: string;
}

/** Hostname without a leading `www.`, lowercased. Returns null for junk input. */
export function hostOf(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

function now(): string {
  return new Date().toISOString();
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value ? value : fallback;
}

function count(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function parse(row: HistoryRow): ScrapedSite | null {
  try {
    const obj = JSON.parse(row.data) as Partial<ScrapedSite>;
    if (!obj || typeof obj.host !== 'string') return null;
    return {
      id: row.id,
      host: obj.host,
      firstSeenAt: text(obj.firstSeenAt),
      lastSeenAt: text(obj.lastSeenAt),
      carCount: count(obj.carCount),
      scans: count(obj.scans),
      found: count(obj.found),
      origin: obj.origin === 'backfill' ? 'backfill' : 'scrape',
    };
  } catch {
    return null;
  }
}

export interface RememberOptions {
  /** Cars the scan found on the page, imported or not. */
  found?: number;
  /** Cars actually imported into stock from this site. */
  imported?: number;
  /** True when the row is reconstructed from existing cars, not a live scrape. */
  backfill?: boolean;
}

export const scrapedSites = {
  /**
   * Remembers a scrape of `url` that reached the site and returned car listings.
   *
   * Recorded even when nothing is imported: finding five cars and importing none
   * still proves the site is worth returning to, and losing that would be the
   * same gap this table exists to close.
   */
  async remember(url: string, options: RememberOptions = {}): Promise<ScrapedSite | null> {
    const host = hostOf(url);
    if (!host) return null;
    const found = count(options.found);
    const imported = count(options.imported);
    const existing = await this.get(host);
    const stamp = now();

    if (existing) {
      const site: ScrapedSite = {
        id: existing.id,
        host,
        // A reconstructed row keeps its original first-sighting when a real
        // scrape later arrives; only a live scrape advances the counters.
        firstSeenAt: existing.firstSeenAt || stamp,
        lastSeenAt: options.backfill ? existing.lastSeenAt || stamp : stamp,
        carCount: existing.carCount + imported,
        scans: existing.scans + (options.backfill ? 0 : 1),
        found: options.backfill ? Math.max(existing.found, found) : found,
        origin: existing.origin === 'backfill' && !options.backfill ? 'backfill' : existing.origin,
      };
      await sql.run('UPDATE scrape_history SET data = ? WHERE id = ?', [JSON.stringify(site), existing.id]);
      return site;
    }

    const fresh: ScrapedSite = {
      id: 0,
      host,
      firstSeenAt: stamp,
      lastSeenAt: stamp,
      carCount: imported,
      scans: options.backfill ? 0 : 1,
      found,
      origin: options.backfill ? 'backfill' : 'scrape',
    };
    await sql.run('INSERT INTO scrape_history (data) VALUES (?)', [JSON.stringify(fresh)]);
    fresh.id = await this.lastId();
    return fresh;
  },

  /**
   * Reconstructs history from the cars already in stock.
   *
   * Only `source_url` is consulted. That is the page a car was listed on, so it
   * is real evidence the site was used; an image URL would name an image CDN
   * instead. Entries made this way are marked `backfill`, because they are an
   * inference from car records rather than a logged scrape, and a site that was
   * scraped but yielded nothing cannot be recovered at all — it left no trace.
   */
  async backfillFromCars(cars: Array<{ source_url?: string }>): Promise<{ hosts: string[]; added: number }> {
    const counts = new Map<string, number>();
    for (const car of cars) {
      const host = hostOf(String(car?.source_url || ''));
      if (!host) continue;
      counts.set(host, (counts.get(host) || 0) + 1);
    }
    const hosts = [...counts.keys()].sort();
    let added = 0;
    for (const host of hosts) {
      const existing = await this.get(host);
      const n = counts.get(host) || 0;
      if (existing) {
        // Already known: only fill in cars it did not already account for.
        if (n > existing.carCount) {
          const site: ScrapedSite = { ...existing, carCount: n };
          await sql.run('UPDATE scrape_history SET data = ? WHERE id = ?', [JSON.stringify(site), existing.id]);
        }
        continue;
      }
      await this.remember('https://' + host, { imported: n, found: n, backfill: true });
      added += 1;
    }
    return { hosts, added };
  },

  /** Every remembered site, most recently used first. */
  async all(): Promise<ScrapedSite[]> {
    const rows = await sql.all<HistoryRow>('SELECT id, data FROM scrape_history ORDER BY id');
    const sites = rows.map(parse).filter((s): s is ScrapedSite => s !== null);
    return sites.sort((a, b) => {
      if (a.lastSeenAt === b.lastSeenAt) return a.host.localeCompare(b.host);
      return a.lastSeenAt < b.lastSeenAt ? 1 : -1;
    });
  },

  async get(host: string): Promise<ScrapedSite | null> {
    const rows = await sql.all<HistoryRow>('SELECT id, data FROM scrape_history ORDER BY id');
    for (const row of rows) {
      const site = parse(row);
      if (site && site.host === host) return site;
    }
    return null;
  },

  async lastId(): Promise<number> {
    const r = await sql.get<{ m: number | bigint }>('SELECT COALESCE(MAX(id), 0) AS m FROM scrape_history');
    return Number(r?.m ?? 0);
  },
};
