import { settings } from '../db/settings';

/**
 * Durable record of a single cron invocation, stored in the existing `settings`
 * table (k/v) so no new DDL or migration is required. Keyed by route name.
 */
export interface CronRunRecord {
  route: string;
  status: 'success' | 'failure';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  error?: string;
  trigger?: string;
}

const KNOWN_ROUTES = [
  'charging',
  'discovery',
  'whatsapp-distribution',
  'whatsapp-webhook-events',
] as const;

function keyFor(route: string): string {
  return `cron.run.${route}`;
}

/**
 * Persist the outcome of a cron invocation. Last-write-wins is acceptable for
 * monitoring: a concurrent invocation simply overwrites with its own result.
 */
export async function recordCronRun(record: CronRunRecord): Promise<void> {
  await settings.set(keyFor(record.route), record);
}

/**
 * Read the last recorded run for every known route. Returns `null` for routes
 * that have never run (or whose record is unreadable).
 */
export async function getCronRuns(): Promise<Record<string, CronRunRecord | null>> {
  const result: Record<string, CronRunRecord | null> = {};
  for (const route of KNOWN_ROUTES) {
    const record = await settings.get<CronRunRecord>(keyFor(route), null);
    result[route] = record && typeof record === 'object' && 'status' in record ? record : null;
  }
  return result;
}

export { KNOWN_ROUTES };