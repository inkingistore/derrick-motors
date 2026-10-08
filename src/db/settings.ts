import { sql } from './connection';
import type { SiteSettings } from '../types';

export const DEFAULT_CATEGORIES = ['city', 'sedan', 'suv', 'pickup', 'hatchback', 'mpv'];

function s2json(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

export const settings = {
  async get<T = unknown>(key: string, fallback: T | null = null): Promise<T | null> {
    const row = await sql.get<{ v: string }>('SELECT v FROM settings WHERE k = ?', [key]);
    if (!row) return fallback;
    const parsed = s2json(row.v);
    return parsed === null || parsed === undefined ? fallback : (parsed as T);
  },
  async set(key: string, value: unknown): Promise<void> {
    await sql.run(
      'INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      [key, JSON.stringify(value)]
    );
  },
  defaults(): SiteSettings {
    return { heroImage: '', categories: [...DEFAULT_CATEGORIES] };
  },
  async loadSiteSettings(): Promise<SiteSettings> {
    const stored = ((await this.get('site')) || {}) as Partial<SiteSettings>;
    const merged: SiteSettings = { heroImage: '', categories: [...DEFAULT_CATEGORIES], ...stored };
    merged.heroImage = typeof merged.heroImage === 'string' ? merged.heroImage : '';
    merged.categories =
      Array.isArray(merged.categories) && merged.categories.length
        ? [...new Set(merged.categories.map((c) => String(c).trim().toLowerCase()).filter(Boolean))]
        : [...DEFAULT_CATEGORIES];
    return merged;
  },
  async saveSiteSettings(site: SiteSettings): Promise<void> {
    await this.set('site', site);
  },
};
