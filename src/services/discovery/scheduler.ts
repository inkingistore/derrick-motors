import { config } from '../../config';
import { registerSources, runDiscoveryAll } from './sync';

/**
 * Scheduled discovery.
 *
 * Two deliberate differences from the charging scheduler:
 *
 *  - **Registration happens on every start, not just at boot.** A hosting
 *    platform may cold-start the function much more often than it runs the
 *    timer, and a source the administrator added must appear without a manual
 *    migration step. Registration never enables anything, so this is safe.
 *  - **One pass, not one timer per source.** Sources differ wildly in how often
 *    they should be checked, but on serverless the cheapest correct thing is a
 *    single pass over the enabled sources, spaced out by the per-host politeness
 *    in the fetch layer.
 *
 * Timers are `unref`'d so they never keep a process alive, and the whole thing
 * is a no-op unless `DISCOVERY_ENABLED=true`.
 */

let discoveryTimer: NodeJS.Timeout | null = null;
let started = false;
let running = false;

const MINUTE = 60 * 1000;

function log(message: string): void {
  console.log(`[discovery] ${message}`);
}

/** One scheduled pass. Safe to call from a cron endpoint. */
export async function runScheduledDiscovery(trigger: string): Promise<void> {
  // A long pass must not overlap itself on a slow instance; the per-source
  // guard inside `syncSource` covers the finer-grained case.
  if (running) {
    log(`skipping ${trigger}: a discovery pass is already running`);
    return;
  }
  running = true;
  try {
    await registerSources();
    await runDiscoveryAll(trigger);
  } catch (err) {
    // A discovery failure must never take the process down: the site's own
    // traffic has nothing to do with whether a scraper succeeded.
    log(`pass failed: ${(err as Error).message}`);
  } finally {
    running = false;
  }
}

export function startDiscoveryScheduler(): void {
  if (started) return;
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
  if (!config.discovery.enabled) {
    log('automatic discovery disabled (set DISCOVERY_ENABLED=true to enable)');
    return;
  }

  started = true;

  const initialDelay = Math.max(0, config.discovery.initialDelaySec) * 1000;
  setTimeout(() => {
    void runScheduledDiscovery('scheduler-initial');
  }, initialDelay).unref();

  discoveryTimer = setInterval(
    () => void runScheduledDiscovery('scheduler'),
    Math.max(15, config.discovery.intervalMin) * MINUTE
  );
  discoveryTimer.unref();

  log(`scheduler started: discovery every ${config.discovery.intervalMin} min`);
}

export function stopDiscoveryScheduler(): void {
  if (discoveryTimer) clearInterval(discoveryTimer);
  discoveryTimer = null;
  started = false;
}

/** Test seam. */
export function __discoverySchedulerState(): { started: boolean; hasTimer: boolean; running: boolean } {
  return { started, hasTimer: Boolean(discoveryTimer), running };
}
