import { db } from './connection';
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
  get<T = unknown>(key: string, fallback: T | null = null): T | null {
    const row = db.prepare('SELECT v FROM settings WHERE k = ?').get(key) as { v: string } | undefined;
    if (!row) return fallback;
    const parsed = s2json(row.v);
    return parsed === null || parsed === undefined ? fallback : (parsed as T);
  },
  set(key: string, value: unknown): void {
    db.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(
      key,
      JSON.stringify(value)
    );
  },
  defaults(): SiteSettings {
    return { heroImage: '', categories: [...DEFAULT_CATEGORIES] };
  },
  loadSiteSettings(): SiteSettings {
    const stored = (this.get('site') || {}) as Partial<SiteSettings>;
    const merged: SiteSettings = { heroImage: '', categories: [...DEFAULT_CATEGORIES], ...stored };
    merged.heroImage = typeof merged.heroImage === 'string' ? merged.heroImage : '';
    merged.categories =
      Array.isArray(merged.categories) && merged.categories.length
        ? [...new Set(merged.categories.map((c) => String(c).trim().toLowerCase()).filter(Boolean))]
        : [...DEFAULT_CATEGORIES];
    return merged;
  },
  saveSiteSettings(site: SiteSettings): void {
    this.set('site', site);
  },
};