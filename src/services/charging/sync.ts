import {
  chargingDataSources,
  chargingStations,
  chargingSyncRuns,
  withChargingTransaction,
} from '../../db/charging';
import { config } from '../../config';
import { isUsableStation } from './normalize';
import { CHARGING_PROVIDERS, getProvider } from './providers';
import type { ChargingProviderAdapter, SyncOutcome } from './types';

/**
 * Synchronization engine.
 *
 * One provider at a time, one transaction per run, and every attempt recorded
 * so the admin view can answer "when did this last work, and what failed".
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Prevents two concurrent runs for the same provider inside one process. */
const inFlight = new Set<string>();

/** Last successful `date_from` cursor per provider, for incremental pulls. */
const cursors = new Map<string, string>();

const EMPTY_OUTCOME = {
  imported: 0,
  updated: 0,
  unchanged: 0,
  deactivated: 0,
  duplicatesMerged: 0,
  skippedInvalid: 0,
  httpRequests: 0,
};

/** Registers every adapter so the admin view can list configured providers. */
export async function registerProviders(): Promise<void> {
  for (const provider of CHARGING_PROVIDERS) {
    await chargingDataSources.upsert({
      providerKey: provider.key,
      displayName: provider.displayName,
      kind: provider.kind,
      // A provider is only enabled once its credentials are actually present.
      enabled: provider.isConfigured(),
      authMode: provider.kind === 'ocpi' ? 'ocpi-token' : 'api-key',
      credentialEnv:
        provider.key === 'openchargemap'
          ? 'CHARGING_OCM_API_KEY'
          : provider.key === 'ocpi'
            ? 'CHARGING_OCPI_AUTHORIZATION_TOKEN'
            : null,
      docsUrl:
        provider.key === 'openchargemap'
          ? 'https://openchargemap.org/develop/api'
          : provider.key === 'ocpi'
            ? 'https://github.com/ocpi/ocpi'
            : null,
      contactNote: provider.accessNote,
      config: provider.capabilities ?? null,
    });
  }
}

export interface SyncOptions {
  triggeredBy?: string;
  /** Runs even without credentials, used by the admin panel to test a source. */
  force?: boolean;
}

function outcome(
  providerKey: string,
  startedAt: string,
  patch: Partial<SyncOutcome>
): SyncOutcome {
  return {
    providerKey,
    status: 'failed',
    ...EMPTY_OUTCOME,
    error: null,
    startedAt,
    finishedAt: new Date().toISOString(),
    ...patch,
  };
}

/**
 * Synchronizes one provider.
 *
 * Transport failures are retried with exponential backoff. Permanent failures
 * (missing credentials, refused authorization) are recorded and skipped rather
 * than retried, because retrying cannot grant access.
 */
export async function syncProvider(
  providerKey: string,
  options: SyncOptions = {}
): Promise<SyncOutcome> {
  const startedAt = new Date().toISOString();
  const provider: ChargingProviderAdapter | undefined = getProvider(providerKey);

  if (!provider) {
    return outcome(providerKey, startedAt, {
      error: `Unknown provider "${providerKey}"`,
    });
  }

  if (!options.force && !provider.isConfigured()) {
    await chargingDataSources.markResult(providerKey, 'awaiting_credentials', null);
    return outcome(providerKey, startedAt, { status: 'skipped' });
  }

  if (inFlight.has(providerKey)) {
    return outcome(providerKey, startedAt, {
      status: 'skipped',
      error: 'A sync is already running for this provider',
    });
  }

  inFlight.add(providerKey);
  await chargingDataSources.markAttempt(providerKey);

  const runId = await chargingSyncRuns.start(providerKey, options.triggeredBy ?? 'manual');
  const maxAttempts = Math.max(1, config.charging.maxRetries);
  let lastError: Error | null = null;
  let snapshot: Awaited<ReturnType<ChargingProviderAdapter['fetchSnapshot']>> | null =
    null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      snapshot = await provider.fetchSnapshot(cursors.get(providerKey) ?? null);
      lastError = null;
      break;
    } catch (err) {
      lastError = err as Error;
      if (attempt < maxAttempts) {
        await sleep(config.charging.retryBaseMs * 2 ** (attempt - 1));
      }
    }
  }

  if (!snapshot) {
    const message = lastError?.message ?? 'Unknown provider failure';
    await chargingSyncRuns.finish(runId, { status: 'failed', ...EMPTY_OUTCOME, error: message });
    await chargingDataSources.markResult(providerKey, 'error', message);
    inFlight.delete(providerKey);
    return outcome(providerKey, startedAt, { error: message });
  }

  const now = new Date().toISOString();

  try {
    const applied = await withChargingTransaction(async () => {
      const seenPublicIds = new Set<string>();
      let imported = 0;
      let updated = 0;
      let merged = 0;
      // Upstream skips plus anything this engine rejected on its own.
      let skippedInvalid = snapshot!.skipped.length;

      for (const candidate of snapshot!.stations) {
        // Adapters are third-party code: re-check usability here rather than
        // trusting that every provider filtered junk out for us.
        const station = { ...candidate, providerKey: candidate.providerKey || providerKey };
        if (!isUsableStation(station)) {
          skippedInvalid += 1;
          continue;
        }

        const result = await chargingStations.upsert(station, now);
        if (result.outcome === 'inserted') imported += 1;
        else if (result.outcome === 'updated') updated += 1;
        else merged += 1;

        const row = await chargingStations.get(result.id);
        if (row) seenPublicIds.add(row.public_id);
      }

      // Only prune rows this same provider owns that the run did not see.
      const deactivated = await chargingStations.deactivateMissing(
        providerKey,
        seenPublicIds,
        now
      );

      return { imported, updated, merged, deactivated, skippedInvalid };
    });

    // Anything skipped upstream was unusable (no id, no coordinates).
    const partial = applied.skippedInvalid > 0;
    const status = partial ? 'partial' : 'success';
    const skipNote = partial
      ? `${applied.skippedInvalid} record(s) skipped as unusable`
      : null;

    await chargingSyncRuns.finish(runId, {
      status,
      imported: applied.imported,
      updated: applied.updated,
      unchanged: 0,
      deactivated: applied.deactivated,
      duplicatesMerged: applied.merged,
      skippedInvalid: applied.skippedInvalid,
      httpRequests: snapshot.httpRequests,
      error: skipNote,
    });
    await chargingDataSources.markResult(providerKey, 'connected', null);
    cursors.set(providerKey, now);
    inFlight.delete(providerKey);

    return outcome(providerKey, startedAt, {
      status,
      imported: applied.imported,
      updated: applied.updated,
      deactivated: applied.deactivated,
      duplicatesMerged: applied.merged,
      skippedInvalid: applied.skippedInvalid,
      httpRequests: snapshot.httpRequests,
      error: skipNote,
    });
  } catch (err) {
    const message = (err as Error).message;
    await chargingSyncRuns.finish(runId, {
      status: 'failed',
      ...EMPTY_OUTCOME,
      skippedInvalid: snapshot.skipped.length,
      httpRequests: snapshot.httpRequests,
      error: message,
    });
    await chargingDataSources.markResult(providerKey, 'error', message);
    inFlight.delete(providerKey);
    return outcome(providerKey, startedAt, {
      error: message,
      skippedInvalid: snapshot.skipped.length,
      httpRequests: snapshot.httpRequests,
    });
  }
}

export async function syncAllProviders(
  options: SyncOptions = {}
): Promise<SyncOutcome[]> {
  const results: SyncOutcome[] = [];
  for (const provider of CHARGING_PROVIDERS) {
    results.push(await syncProvider(provider.key, options));
  }
  return results;
}

export interface ProviderHealth {
  providerKey: string;
  displayName: string;
  kind: string;
  configured: boolean;
  enabled: boolean;
  status: string;
  lastError: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureError: string | null;
  stationsImported: number;
  accessNote: string;
}

export async function providerHealth(): Promise<ProviderHealth[]> {
  await registerProviders();
  const result: ProviderHealth[] = [];
  for (const provider of CHARGING_PROVIDERS) {
    const row = await chargingDataSources.get(provider.key);
    const failure = await chargingSyncRuns.lastFailure(provider.key);
    const owned = (await chargingStations.list({ limit: 2000 })).filter(
      (station) => station.provider_key === provider.key && station.active
    ).length;

    result.push({
      providerKey: provider.key,
      displayName: provider.displayName,
      kind: provider.kind,
      configured: provider.isConfigured(),
      enabled: Boolean(row?.enabled),
      status: row?.status ?? 'pending',
      lastError: row?.last_error ?? null,
      lastSuccessAt: row?.last_success_at ?? null,
      lastFailureAt: failure?.finished_at ?? null,
      lastFailureError: failure?.error ?? null,
      stationsImported: owned,
      accessNote: provider.accessNote,
    });
  }
  return result;
}

/** Test seam: clears in-flight guards and cursors between test cases. */
export function __resetSyncState(): void {
  inFlight.clear();
  cursors.clear();
}