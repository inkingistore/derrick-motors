import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface VercelCron {
  path: string;
  schedule: string;
}

// `npm test` runs from the repository root.
const config = JSON.parse(readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8')) as { crons?: VercelCron[] };

describe('vercel.json cron configuration', () => {
  it('schedules the WhatsApp distribution recovery cron', () => {
    const entry = (config.crons || []).find((cron) => cron.path === '/api/cron/whatsapp-distribution');
    expect(entry).toBeTruthy();
    expect(entry!.schedule.trim().split(/\s+/)).toHaveLength(5);
  });

  it('schedules durable inbound WhatsApp webhook recovery as a daily Hobby-compatible fallback', () => {
    const entry = (config.crons || []).find((cron) => cron.path === '/api/cron/whatsapp-webhook-events');
    expect(entry?.schedule).toBe('0 4 * * *');
  });

  it('keeps the existing charging and discovery crons', () => {
    const paths = (config.crons || []).map((cron) => cron.path);
    expect(paths).toContain('/api/cron/charging');
    expect(paths).toContain('/api/cron/discovery');
  });

  it('gives every cron a five-field schedule and a unique path', () => {
    const crons = config.crons || [];
    expect(crons.length).toBeGreaterThan(0);
    for (const cron of crons) {
      expect(cron.schedule.trim().split(/\s+/)).toHaveLength(5);
      expect(cron.path.startsWith('/api/cron/')).toBe(true);
    }
    expect(new Set(crons.map((cron) => cron.path)).size).toBe(crons.length);
  });
});
