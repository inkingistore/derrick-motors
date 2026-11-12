import { config } from '../../config';
import { CHARGING_PROVIDERS } from './providers';
import { syncProvider } from './sync';
import type { ChargingProviderAdapter } from './types';

/**
 * Automatic synchronization.
 *
 * Timers are `unref`'d so they never keep a process alive (important for tests
 * and one-off scripts), and every run is logged so a hosting platform's output
 * shows the integration working without an admin having to ask.
 */

let catalogTimer: NodeJS.Timeout | null = null;
let statusTimer: NodeJS.Timeout | null = null;
let started = false;

const MINUTE = 60 * 1000;

function log(message: string): void {
  console.log(`[charging] ${message}`);
}

export async function runCatalogSync(trigger: string): Promise<void> {
  // The master switch must hold for every automatic caller, not only the
  // in-process scheduler: the Vercel cron used to run regardless of it.
  if (!config.charging.enabled) {
    log(`catalog sync skipped (${trigger}): CHARGING_ENABLED is not set`);
    return;
  }
  for (const provider of CHARGING_PROVIDERS) {
    if (!provider.isConfigured()) continue;
    try {
      const result = await syncProvider(provider.key, { triggeredBy: trigger });
      log(
        `${provider.key}: ${result.status} ` +
          `(+${result.imported} new, ~${result.updated} updated, ` +
          `${result.duplicatesMerged} merged, -${result.deactivated} removed)`
      );
      if (result.error) log(`${provider.key}: ${result.error}`);
    } catch (err) {
      log(`${provider.key}: unexpected sync failure - ${(err as Error).message}`);
    }
  }
}

async function runStatusSync(): Promise<void> {
  for (const provider of CHARGING_PROVIDERS) {
    if (!provider.fetchStatus || !provider.isConfigured()) continue;
    try {
      const updates = await provider.fetchStatus();
      log(`${provider.key}: ${updates.length} status update(s) received`);
    } catch (err) {
      log(`${provider.key}: status sync failed - ${(err as Error).message}`);
    }
  }
}

/**
 * Starts the background sync. No-op unless CHARGING_ENABLED=true, so enabling
 * it is an explicit operator decision rather than a side effect of booting.
 */
export function startChargingScheduler(): void {
  if (started) return;
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
  if (!config.charging.enabled) {
    log('automatic sync disabled (set CHARGING_ENABLED=true to enable)');
    return;
  }

  started = true;

  const initialDelay = Math.max(0, config.charging.initialDelaySec) * 1000;
  setTimeout(() => {
    void runCatalogSync('scheduler-initial');
  }, initialDelay).unref();

  catalogTimer = setInterval(
    () => void runCatalogSync('scheduler'),
    Math.max(5, config.charging.syncIntervalMin) * MINUTE
  );
  catalogTimer.unref();

  const statusCapable = CHARGING_PROVIDERS.some((p) => Boolean(p.fetchStatus));
  if (statusCapable) {
    statusTimer = setInterval(
      () => void runStatusSync(),
      Math.max(1, config.charging.statusIntervalMin) * MINUTE
    );
    statusTimer.unref();
  }

  log(
    `scheduler started: catalog every ${config.charging.syncIntervalMin} min` +
      (statusTimer ? `, status every ${config.charging.statusIntervalMin} min` : '')
  );
}

export function stopChargingScheduler(): void {
  if (catalogTimer) clearInterval(catalogTimer);
  if (statusTimer) clearInterval(statusTimer);
  catalogTimer = null;
  statusTimer = null;
  started = false;
}

/** Test seam. */
export function __schedulerState(): { started: boolean; hasCatalog: boolean; hasStatus: boolean } {
  return { started, hasCatalog: Boolean(catalogTimer), hasStatus: Boolean(statusTimer) };
}

export type { ChargingProviderAdapter };
