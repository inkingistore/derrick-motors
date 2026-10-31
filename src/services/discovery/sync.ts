import { config } from '../../config';
import { cars } from '../../db/cars';
import {
  discoveredVehicles,
  discoveryDecisions,
  discoveryErrors,
  discoveryLinks,
  discoveryRuns,
  discoverySources,
  type DiscoveredVehicleRow,
} from '../../db/discovery';
import { settings } from '../../db/settings';
import { invalidateCarCache } from '../inventory';
import type { Car } from '../../types';
import { findDuplicate, isFlagged, type DedupeExisting } from './dedupe';
import { importCandidateImages } from './images';
import { incompleteFields, isCatalogEligible } from './normalize';
import { DISCOVERY_PROVIDERS, getProvider } from './providers';
import type {
  DiscoveredCandidate,
  DiscoveryFetchOptions,
  DiscoveryOutcome,
  DiscoverySourceAdapter,
  SourceError,
  SourceSnapshot,
} from './types';

/**
 * Discovery engine.
 *
 * One source at a time, one run row per attempt, everything recorded. The
 * engine's job is to turn a source's raw output into rows an administrator can
 * act on while holding four invariants:
 *
 *  1. **Nothing is published here.** This file never writes to `cars`. Publishing
 *     is a separate, administrator-triggered function at the bottom.
 *  2. **Nothing is priced here.** `retail_price_rwf` is only ever written by
 *     `setRetailPrice`, called from the admin price route.
 *  3. **Ineligible powertrains never enter the catalog.** A hybrid, PHEV, petrol
 *     or diesel vehicle, or one whose powertrain could not be determined, is
 *     counted and dropped.
 *  4. **A likely duplicate becomes a link, not a second vehicle.**
 */

/** Prevents two concurrent runs for the same source inside one process. */
const inFlight = new Set<string>();

function log(message: string): void {
  console.log(`[discovery] ${message}`);
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* Source registration                                                 */
/* ------------------------------------------------------------------ */

/**
 * Registers every adapter in `discovery_sources`.
 *
 * `enabled` is deliberately not passed: a source's on/off switch is the
 * administrator's, and re-registering on boot must never turn a source back on.
 * A newly inserted source starts disabled.
 */
export async function registerSources(): Promise<void> {
  for (const provider of DISCOVERY_PROVIDERS) {
    try {
      await discoverySources.upsert({
        sourceKey: provider.key,
        displayName: provider.displayName,
        tier: provider.tier,
        kind: provider.kind,
        baseUrl: provider.baseUrl || null,
        language: provider.language || null,
        country: provider.country,
        accessMode: provider.accessMode,
        robotsPolicy: provider.robotsPolicy,
        licenseNote: provider.licenseNote,
      });
      if (!provider.isConfigured()) {
        await discoverySources.markResult(provider.key, 'unavailable', provider.accessNote);
      }
    } catch (err) {
      log(`failed to register source ${provider.key}: ${(err as Error).message}`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Eligibility                                                         */
/* ------------------------------------------------------------------ */

function eligible(candidate: DiscoveredCandidate): boolean {
  return isCatalogEligible(candidate.powertrainType, config.discovery.allowedPowertrains);
}

/* ------------------------------------------------------------------ */
/* One source run                                                      */
/* ------------------------------------------------------------------ */

export interface SyncSourceOptions {
  trigger: string;
  /** Run even when the source is disabled. Used by the "run this source" button. */
  force?: boolean;
}

function emptyOutcome(sourceKey: string, status: DiscoveryOutcome['status'], error: string | null, note?: string | null): DiscoveryOutcome {
  const now = new Date().toISOString();
  return {
    sourceKey,
    status,
    found: 0,
    imported: 0,
    updated: 0,
    unchanged: 0,
    duplicates: 0,
    skippedIneligible: 0,
    skippedInvalid: 0,
    imagesDownloaded: 0,
    httpRequests: 0,
    robotsDisallowed: 0,
    error,
    note: note ?? null,
    startedAt: now,
    finishedAt: now,
  };
}

export async function syncSource(sourceKey: string, options: SyncSourceOptions): Promise<DiscoveryOutcome> {
  const provider = getProvider(sourceKey);
  if (!provider) {
    return emptyOutcome(sourceKey, 'failed', `Unknown source: ${sourceKey}`);
  }

  if (!provider.isConfigured()) {
    await discoverySources.markResult(sourceKey, 'unavailable', provider.accessNote);
    return emptyOutcome(sourceKey, 'skipped', null, provider.accessNote);
  }

  if (inFlight.has(sourceKey)) {
    return emptyOutcome(sourceKey, 'skipped', null, 'A run for this source is already in progress.');
  }

  const sourceRow = await discoverySources.get(sourceKey);
  if (!sourceRow) {
    return emptyOutcome(sourceKey, 'failed', 'Source is not registered.');
  }
  if (!sourceRow.enabled && !options.force) {
    return emptyOutcome(sourceKey, 'skipped', null, 'Source is disabled.');
  }

  inFlight.add(sourceKey);
  const startedAt = new Date().toISOString();
  const runId = await discoveryRuns.start(sourceKey, options.trigger);
  await discoverySources.markAttempt(sourceKey);

  const sourceConfig = parseJson<Record<string, unknown>>(sourceRow.config_json, {});
  const counter = { count: 0 };

  let snapshot: SourceSnapshot | null = null;
  let failure: string | null = null;

  for (let attempt = 0; attempt <= config.discovery.maxRetries; attempt++) {
    try {
      snapshot = await provider.fetchSnapshot({
        since: sourceRow.last_success_at,
        maxRecords: config.discovery.maxRecordsPerRun,
        maxPages: config.discovery.maxPagesPerRun,
        config: sourceConfig,
        counter,
      } satisfies DiscoveryFetchOptions);
      failure = null;
      break;
    } catch (err) {
      failure = (err as Error).message;
      log(`${sourceKey}: attempt ${attempt + 1} threw: ${failure}`);
      if (attempt < config.discovery.maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, config.discovery.retryBaseMs * 2 ** attempt));
      }
    }
  }

  if (!snapshot) {
    const error = failure ?? 'Source produced no result.';
    await discoveryErrors.add({ runId, sourceKey, stage: 'fetch', message: error });
    await discoveryRuns.finish(runId, { status: 'failed', httpRequests: counter.count, error });
    await discoverySources.markResult(sourceKey, 'error', error);
    inFlight.delete(sourceKey);
    log(`${sourceKey}: failed — ${error}`);
    return { ...emptyOutcome(sourceKey, 'failed', error), startedAt, httpRequests: counter.count };
  }

  const outcome: DiscoveryOutcome = {
    sourceKey,
    status: 'success',
    found: snapshot.candidates.length,
    imported: 0,
    updated: 0,
    unchanged: 0,
    duplicates: 0,
    skippedIneligible: 0,
    skippedInvalid: 0,
    imagesDownloaded: 0,
    httpRequests: snapshot.httpRequests || counter.count,
    robotsDisallowed: 0,
    error: null,
    note: snapshot.note ?? null,
    startedAt,
    finishedAt: startedAt,
  };

  for (const error of snapshot.errors) {
    if (error.stage === 'robots') outcome.robotsDisallowed += 1;
    await discoveryErrors.add({
      runId,
      sourceKey,
      stage: error.stage,
      sourceUrl: error.sourceUrl ?? null,
      message: error.message,
      blocked: error.blocked,
    });
  }

  const allowImageReuse = sourceConfig.allowImageReuse === true;

  try {
    for (const candidate of snapshot.candidates) {
      try {
        await ingestCandidate(candidate, {
          sourceKey,
          sourceName: provider.displayName,
          allowImageReuse: allowImageReuse === true,
          outcome,
          counter,
        });
      } catch (err) {
        outcome.skippedInvalid += 1;
        await discoveryErrors.add({
          runId,
          sourceKey,
          stage: 'normalize',
          sourceUrl: candidate.sourceUrl,
          message: `Failed to ingest candidate: ${(err as Error).message}`,
        });
      }
    }
  } finally {
    outcome.finishedAt = new Date().toISOString();
    const failed = outcome.error !== null;
    const status = failed ? 'failed' : snapshot.errors.some((e: SourceError) => !e.blocked) ? 'partial' : 'success';
    await discoveryRuns.finish(runId, {
      status,
      found: outcome.found,
      imported: outcome.imported,
      updated: outcome.updated,
      unchanged: outcome.unchanged,
      duplicates: outcome.duplicates,
      skippedIneligible: outcome.skippedIneligible,
      skippedInvalid: outcome.skippedInvalid,
      imagesDownloaded: outcome.imagesDownloaded,
      httpRequests: outcome.httpRequests,
      robotsDisallowed: outcome.robotsDisallowed,
      error: outcome.error,
    });
    await discoverySources.markResult(sourceKey, outcome.error ? 'error' : status === 'partial' ? 'partial' : 'ok', outcome.error);
    inFlight.delete(sourceKey);
  }

  outcome.status = outcome.error ? 'failed' : outcome.skippedInvalid && !outcome.imported ? 'partial' : 'success';
  log(
    `${sourceKey}: ${outcome.status} — found ${outcome.found}, new ${outcome.imported}, updated ${outcome.updated}, ` +
      `duplicates ${outcome.duplicates}, ineligible ${outcome.skippedIneligible}, invalid ${outcome.skippedInvalid}`
  );
  return outcome;
}

/* ------------------------------------------------------------------ */
/* Candidate ingestion                                                 */
/* ------------------------------------------------------------------ */

interface IngestContext {
  sourceKey: string;
  sourceName: string;
  allowImageReuse: boolean;
  outcome: DiscoveryOutcome;
  counter: { count: number };
}

interface IngestContext {
  sourceKey: string;
  sourceName: string;
  allowImageReuse: boolean;
  outcome: DiscoveryOutcome;
  counter: { count: number };
}

/** What ingesting one candidate did. Drives the per-item result of a manual import. */
export type IngestVerdict =
  | 'imported'
  | 'updated'
  | 'unchanged'
  | 'duplicate'
  | 'ineligible'
  | 'invalid';

async function ingestCandidate(
  candidate: DiscoveredCandidate,
  context: IngestContext
): Promise<IngestVerdict> {
  const { outcome } = context;

  // A record with neither make nor model cannot be reviewed, priced or found
  // again. It is not a vehicle record, so it is counted and dropped.
  if (!candidate.make && !candidate.model) {
    outcome.skippedInvalid += 1;
    return 'invalid';
  }

  if (!eligible(candidate)) {
    // Hybrid, PHEV, petrol, diesel, hydrogen or undetermined. Never imported
    // into a BEV catalog — classification is recorded nowhere because the row
    // is not created, which is what keeps a mislabelled hybrid out of the site.
    outcome.skippedIneligible += 1;
    return 'ineligible';
  }

  // --- duplicate check before anything is written ---
  const existingByIdentity = await discoveredVehicles.findByIdentity(candidate.make);
  const dedupeRows: DedupeExisting[] = existingByIdentity.map((row) => ({
    id: row.id,
    make: row.make,
    model: row.model,
    model_year: row.model_year,
    variant: row.variant,
    vin: row.vin,
    images_json: row.images_json,
    source_url: row.source_url,
    source_price: row.source_price,
    source_currency: row.source_currency,
    mileage_km: row.mileage_km,
  }));

  // A re-import of the exact same listing is an update of the record we
  // already hold, not a duplicate of it: never flag a row against itself.
  const sameSourceRow = existingByIdentity.find((row) => row.source_url === candidate.sourceUrl);
  const verdict = findDuplicate(candidate, dedupeRows, { excludeId: sameSourceRow?.id ?? null });

  // Definite or probable: this is the same car. Attach a source link to the
  // vehicle we already have and do not create a second one.
  if (verdict.matchedId != null && (verdict.confidence === 'definite' || verdict.confidence === 'probable')) {
    await discoveryLinks.upsert({
      vehicleId: verdict.matchedId,
      sourceKey: candidate.sourceKey,
      sourceUrl: candidate.sourceUrl,
      externalId: candidate.externalId ?? null,
      sourcePrice: candidate.sourcePrice,
      sourceCurrency: candidate.sourceCurrency,
      title: candidate.sourceTitle ?? null,
    });
    await discoveredVehicles.markSeen(verdict.matchedId);
    // Two independent sources agreeing is worth recording as such.
    await discoveredVehicles.setReviewStatus(verdict.matchedId, await statusFor(verdict.matchedId), {
      verification_status: 'partially_verified',
    });
    await discoveryDecisions.add(
      verdict.matchedId,
      'duplicate_attached',
      'discovery-engine',
      `${verdict.confidence} match (${verdict.reasons.join(', ')}) from ${candidate.sourceKey}: ${candidate.sourceUrl}`
    );
    outcome.duplicates += 1;
    return 'duplicate';
  }

  // --- images ---
  const images = await importCandidateImages(candidate, {
    allowReuse: context.allowImageReuse,
    sourceName: context.sourceName,
    sourceUrl: candidate.sourceUrl,
    counter: context.counter,
  });
  if (images.storedCount) outcome.imagesDownloaded += images.storedCount;
  for (const error of images.errors) {
    await discoveryErrors.add({
      sourceKey: context.sourceKey,
      stage: 'normalize',
      sourceUrl: candidate.sourceUrl,
      message: `Image: ${error}`,
    });
  }

  const flagged = verdict.matchedId != null && isFlagged(verdict);

  const payload = {
    make: candidate.make,
    model: candidate.model,
    variant: candidate.variant,
    modelYear: candidate.modelYear,
    vin: candidate.vin ?? null,
    powertrainType: candidate.powertrainType,
    vehicleCondition: candidate.vehicleCondition,
    bodyStyle: candidate.bodyStyle,
    vehicleType: candidate.vehicleType,
    drivetrain: candidate.drivetrain,
    transmission: candidate.transmission,
    mileageKm: candidate.mileageKm,
    batteryCapacityKwh: candidate.batteryCapacityKwh,
    electricRangeKm: candidate.electricRangeKm,
    motorPowerKw: candidate.motorPowerKw,
    chargingSpecifications: candidate.chargingSpecifications,
    exteriorColor: candidate.exteriorColor,
    interiorColor: candidate.interiorColor,
    seatCount: candidate.seatCount,
    sourcePrice: candidate.sourcePrice,
    sourceCurrency: candidate.sourceCurrency,
    sourceKey: candidate.sourceKey,
    // The adapter's own name wins, but a registry name is a better label than a
    // blank when an adapter did not set one.
    sourceName: candidate.sourceName || context.sourceName,
    sourceUrl: candidate.sourceUrl,
    externalId: candidate.externalId ?? null,
    sourceTitle: candidate.sourceTitle,
    sourceText: candidate.sourceText,
    availabilityStatus: candidate.availabilityStatus,
    primaryImage: images.urls[0] ?? null,
    images: images.urls,
    imagesStored: images.stored ? 1 : 0,
    imageAttribution: images.attribution,
    reviewStatus: flagged ? 'POSSIBLE_DUPLICATE' : 'DISCOVERED',
    verificationStatus: 'unverified',
  };

  const { id, outcome: writeOutcome } = await discoveredVehicles.upsert(payload);

  if (flagged) {
    await discoveredVehicles.setDuplicate(id, verdict.matchedId, verdict.score, null);
    // A row that only just appeared cannot be a duplicate of itself.
    await discoveryDecisions.add(
      id,
      'duplicate_flagged',
      'discovery-engine',
      `${verdict.confidence} (score ${verdict.score.toFixed(2)}): ${verdict.reasons.join(', ')}`
    );
  }

  await discoveryLinks.upsert({
    vehicleId: id,
    sourceKey: candidate.sourceKey,
    sourceUrl: candidate.sourceUrl,
    externalId: candidate.externalId ?? null,
    sourcePrice: candidate.sourcePrice,
    sourceCurrency: candidate.sourceCurrency,
    title: candidate.sourceTitle ?? null,
  });

  if (writeOutcome === 'inserted') {
    outcome.imported += 1;
    // What is missing drives the "needs data" badge and the administrator's next
    // action, so the absent fields are recorded with the row rather than
    // recomputed on every read.
    const missing = incompleteFields(candidate);
    await discoveredVehicles.setReviewStatus(id, flagged ? 'POSSIBLE_DUPLICATE' : 'DISCOVERED', {
      incomplete_fields: missing.length ? JSON.stringify(missing) : null,
    });
    return 'imported';
  }
  if (writeOutcome === 'updated') {
    outcome.updated += 1;
    return 'updated';
  }
  outcome.unchanged += 1;
  return 'unchanged';
}

/* ------------------------------------------------------------------ */
/* Search selection import                                             */
/* ------------------------------------------------------------------ */

/** One (source, listing URL) pair chosen by the administrator in search. */
export interface ManualImportItem {
  sourceKey: string;
  sourceUrl: string;
}

export type ManualImportOutcome = IngestVerdict | 'refused' | 'blocked' | 'error';

export interface ManualImportResult {
  sourceKey: string;
  sourceUrl: string;
  outcome: ManualImportOutcome;
  vehicleId: number | null;
  message: string | null;
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
  return [];
}

/**
 * The hosts this source may be asked to read.
 *
 * Search results only ever name URLs a source already served, but the import
 * endpoint re-fetches what the client sends, so it validates the host against
 * the source's own configuration first. `manual-url` is the one deliberate
 * exception: pasting an arbitrary URL is its whole purpose, and the fetch layer
 * still enforces robots and the private-network guard.
 */
function allowedHostsFor(
  provider: DiscoverySourceAdapter,
  sourceConfig: Record<string, unknown>
): { allowAny: boolean; hosts: Set<string> } {
  if (provider.key === 'manual-url' || provider.key === 'manual-scrape') return { allowAny: true, hosts: new Set() };
  const hosts = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return;
    // A search template holds a placeholder, so probe a harmless value.
    const host = hostOf(value.replace(/\{(query|q)\}/g, 'probe'));
    if (host) hosts.add(host);
  };
  for (const url of asStringList(sourceConfig.urls)) add(url);
  add(sourceConfig.searchUrlTemplate);
  add(sourceConfig.feedUrl);
  if (provider.baseUrl) add(provider.baseUrl);
  return { allowAny: false, hosts };
}

function normalizedUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

function urlPathKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

/** Whether a candidate came from the listing the administrator asked for. */
function urlMatches(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (normalizedUrl(a) === normalizedUrl(b)) return true;
  const pa = urlPathKey(a);
  return !!pa && pa === urlPathKey(b);
}

async function vehicleIdForUrl(sourceUrl: string): Promise<number | null> {
  const trimmed = sourceUrl.replace(/\/+$/, '');
  const found = await discoveryLinks.findBySourceUrls([sourceUrl, trimmed]);
  return found.get(sourceUrl) ?? found.get(trimmed) ?? null;
}

/**
 * Imports an administrator's search selection as drafts.
 *
 * Only `sourceKey` and `sourceUrl` are taken from the caller. The server
 * re-fetches each URL through the same polite, robots-respecting fetch layer a
 * run uses and re-derives the candidate, so a tampered client cannot create a
 * record. Every candidate then goes through `ingestCandidate`, which is the
 * only path that writes a draft and which enforces BEV-only eligibility,
 * duplicate handling and a null retail price.
 */
export async function importCandidateUrls(items: ManualImportItem[]): Promise<ManualImportResult[]> {
  const results: ManualImportResult[] = [];
  const limit = config.discovery.search.maxImportBatch;

  const batch = items.slice(0, limit);
  for (const item of items.slice(limit)) {
    results.push({
      sourceKey: item.sourceKey,
      sourceUrl: item.sourceUrl,
      outcome: 'refused',
      vehicleId: null,
      message: `Over the per-import limit of ${limit}.`,
    });
  }

  const bySource = new Map<string, ManualImportItem[]>();
  for (const item of batch) {
    const list = bySource.get(item.sourceKey) ?? [];
    list.push(item);
    bySource.set(item.sourceKey, list);
  }

  for (const [sourceKey, sourceItems] of bySource) {
    const provider = getProvider(sourceKey);
    const sourceRow = await discoverySources.get(sourceKey);
    const sourceConfig = parseJson<Record<string, unknown>>(sourceRow?.config_json ?? null, {});

    const refuseAll = (message: string): void => {
      for (const item of sourceItems) {
        results.push({ sourceKey, sourceUrl: item.sourceUrl, outcome: 'refused', vehicleId: null, message });
      }
    };

    if (!provider) {
      refuseAll(`Unknown source: ${sourceKey}`);
      continue;
    }
    if (!provider.isConfigured()) {
      refuseAll(provider.accessNote);
      continue;
    }
    if (!provider.fetchUrls) {
      refuseAll('This source cannot re-read a specific listing URL.');
      continue;
    }
    if (!sourceRow) {
      refuseAll('Source is not registered.');
      continue;
    }
    if (!sourceRow.enabled) {
      refuseAll('Source is disabled. Enable it on the Sources tab first.');
      continue;
    }
    if (inFlight.has(sourceKey)) {
      refuseAll('A run for this source is already in progress.');
      continue;
    }

    const allowed = allowedHostsFor(provider, sourceConfig);
    const accepted: ManualImportItem[] = [];
    for (const item of sourceItems) {
      const host = hostOf(item.sourceUrl);
      if (!host) {
        results.push({
          sourceKey,
          sourceUrl: item.sourceUrl,
          outcome: 'refused',
          vehicleId: null,
          message: 'Not an http(s) listing URL.',
        });
        continue;
      }
      if (!allowed.allowAny && !allowed.hosts.has(host)) {
        results.push({
          sourceKey,
          sourceUrl: item.sourceUrl,
          outcome: 'refused',
          vehicleId: null,
          message: `Host ${host} is not configured for this source.`,
        });
        continue;
      }
      accepted.push(item);
    }
    if (!accepted.length) continue;

    inFlight.add(sourceKey);
    const startedAt = new Date().toISOString();
    const runId = await discoveryRuns.start(sourceKey, 'search_import');
    await discoverySources.markAttempt(sourceKey);
    const counter = { count: 0 };
    const outcome = { ...emptyOutcome(sourceKey, 'success', null), startedAt };

    try {
      const snapshot = await provider.fetchUrls(accepted.map((item) => item.sourceUrl), {
        since: sourceRow.last_success_at,
        maxRecords: Math.max(accepted.length, limit),
        maxPages: Math.max(accepted.length, limit),
        config: sourceConfig,
        counter,
      } satisfies DiscoveryFetchOptions);

      outcome.httpRequests = snapshot.httpRequests || counter.count;
      outcome.found = snapshot.candidates.length;

      for (const error of snapshot.errors) {
        if (error.stage === 'robots') outcome.robotsDisallowed += 1;
        await discoveryErrors.add({
          runId,
          sourceKey,
          stage: error.stage,
          sourceUrl: error.sourceUrl ?? null,
          message: error.message,
          blocked: error.blocked,
        });
      }

      const allowImageReuse = sourceConfig.allowImageReuse === true;

      for (const item of accepted) {
        const matched = snapshot.candidates.filter((candidate) => urlMatches(candidate.sourceUrl, item.sourceUrl));
        // A detail page normally yields exactly one vehicle; if it yields several
        // and none matches the URL, the candidate is too ambiguous to import.
        const candidate =
          matched[0] ?? (snapshot.candidates.length === 1 && accepted.length === 1 ? snapshot.candidates[0] : null);

        if (!candidate) {
          const blocked = snapshot.errors.some((error) => error.blocked);
          results.push({
            sourceKey,
            sourceUrl: item.sourceUrl,
            outcome: blocked ? 'blocked' : 'invalid',
            vehicleId: null,
            message: blocked
              ? 'Refused by robots.txt or an access rule, so nothing was read.'
              : 'No vehicle data could be read from this listing.',
          });
          continue;
        }

        try {
          const verdict = await ingestCandidate(candidate, {
            sourceKey,
            sourceName: provider.displayName,
            allowImageReuse,
            outcome,
            counter,
          });
          const vehicleId =
            verdict === 'imported' || verdict === 'updated' || verdict === 'unchanged' || verdict === 'duplicate'
              ? await vehicleIdForUrl(item.sourceUrl)
              : null;
          results.push({ sourceKey, sourceUrl: item.sourceUrl, outcome: verdict, vehicleId, message: null });
        } catch (err) {
          outcome.skippedInvalid += 1;
          await discoveryErrors.add({
            runId,
            sourceKey,
            stage: 'normalize',
            sourceUrl: item.sourceUrl,
            message: `Failed to ingest candidate: ${(err as Error).message}`,
          });
          results.push({
            sourceKey,
            sourceUrl: item.sourceUrl,
            outcome: 'error',
            vehicleId: null,
            message: (err as Error).message,
          });
        }
      }
    } catch (err) {
      outcome.error = (err as Error).message;
      await discoveryErrors.add({ runId, sourceKey, stage: 'fetch', message: outcome.error });
      for (const item of accepted) {
        results.push({
          sourceKey,
          sourceUrl: item.sourceUrl,
          outcome: 'error',
          vehicleId: null,
          message: outcome.error,
        });
      }
    } finally {
      outcome.finishedAt = new Date().toISOString();
      const status = outcome.error ? 'failed' : outcome.skippedInvalid && !outcome.imported ? 'partial' : 'success';
      await discoveryRuns.finish(runId, {
        status,
        found: outcome.found,
        imported: outcome.imported,
        updated: outcome.updated,
        unchanged: outcome.unchanged,
        duplicates: outcome.duplicates,
        skippedIneligible: outcome.skippedIneligible,
        skippedInvalid: outcome.skippedInvalid,
        imagesDownloaded: outcome.imagesDownloaded,
        httpRequests: outcome.httpRequests,
        robotsDisallowed: outcome.robotsDisallowed,
        error: outcome.error,
      });
      await discoverySources.markResult(sourceKey, outcome.error ? 'error' : 'ok', outcome.error);
      inFlight.delete(sourceKey);
      log(
        `${sourceKey}: search import — accepted ${accepted.length}, new ${outcome.imported}, ` +
          `updated ${outcome.updated}, duplicates ${outcome.duplicates}, ineligible ${outcome.skippedIneligible}`
      );
    }
  }

  return results;
}

/** Current review status of a row, so a source link never downgrades it. */
async function statusFor(id: number): Promise<string> {
  const row = await discoveredVehicles.get(id);
  return row?.review_status ?? 'DISCOVERED';
}

/* ------------------------------------------------------------------ */
/* Whole-catalog run                                                   */
/* ------------------------------------------------------------------ */

export async function runDiscoveryAll(
  trigger: string,
  options: { forceKeys?: string[] } = {}
): Promise<DiscoveryOutcome[]> {
  const rows = await discoverySources.all();
  const outcomes: DiscoveryOutcome[] = [];

  for (const row of rows) {
    const forced = options.forceKeys?.includes(row.source_key) ?? false;
    if (!row.enabled && !forced) continue;
    outcomes.push(await syncSource(row.source_key, { trigger, force: forced }));
  }

  const total = outcomes.reduce(
    (acc, o) => ({
      imported: acc.imported + o.imported,
      updated: acc.updated + o.updated,
      duplicates: acc.duplicates + o.duplicates,
    }),
    { imported: 0, updated: 0, duplicates: 0 }
  );
  log(`run complete (${trigger}): ${outcomes.length} sources, new ${total.imported}, updated ${total.updated}, duplicates ${total.duplicates}`);
  return outcomes;
}

/* ------------------------------------------------------------------ */
/* Publication (administrator-only)                                    */
/* ------------------------------------------------------------------ */

export interface PublishResult {
  ok: boolean;
  carId?: number;
  error?: string;
}

/**
 * Copies an approved, priced discovery into the public `cars` inventory.
 *
 * This is the only function in the subsystem that writes to `cars`, and it is
 * only reachable from an authenticated admin route. It refuses, rather than
 * guesses, in four cases: no retail price, an ineligible powertrain, a rejected
 * row, and an unresolved duplicate flag.
 *
 * Idempotent: a vehicle already published returns its existing car id.
 */
export async function publishVehicle(
  vehicleId: number,
  options: { actor: string; category?: string }
): Promise<PublishResult> {
  const row = await discoveredVehicles.get(vehicleId);
  if (!row) return { ok: false, error: 'Vehicle not found' };

  if (row.published_car_id) {
    return { ok: true, carId: row.published_car_id };
  }

  if (row.review_status === 'REJECTED' || row.review_status === 'ARCHIVED') {
    return { ok: false, error: `Cannot publish a ${row.review_status.toLowerCase()} vehicle` };
  }

  if (row.duplicate_of_id != null && row.duplicate_decision == null) {
    return { ok: false, error: 'Resolve the duplicate review before publishing' };
  }

  if (!isCatalogEligible((row.powertrain_type ?? 'UNKNOWN') as never, config.discovery.allowedPowertrains)) {
    return { ok: false, error: `Powertrain ${row.powertrain_type ?? 'unknown'} is not eligible for this catalog` };
  }

  if (!row.retail_price_rwf || row.retail_price_rwf <= 0) {
    return { ok: false, error: 'A retail price is required before publishing' };
  }

  const siteSettings = await settings.loadSiteSettings();
  const categories = siteSettings.categories;
  const category = resolveCategory(options.category, row.body_style, categories);
  if (!category) {
    return {
      ok: false,
      error: `A category is required. Choose one of: ${categories.join(', ')}`,
    };
  }

  const name = buildName(row);
  const images = parseJson<string[]>(row.images_json, []);
  // Only a copy this deployment holds may be shown publicly; a source URL that
  // we did not store stays out of the public gallery.
  const publicImages = row.images_stored ? images : [];

  const car: Omit<Car, 'id'> & { id?: number } = {
    name,
    category,
    price: row.retail_price_rwf,
    year: row.model_year ?? null,
    location: null,
    range: row.electric_range_km != null ? `${row.electric_range_km} km` : undefined,
    battery: row.battery_capacity_kwh != null ? `${row.battery_capacity_kwh} kWh` : undefined,
    image: publicImages[0] || '',
    gallery: publicImages.slice(1),
    status: 'available',
    featured: false,
    fuel: 'Electric',
    transmission: row.transmission ?? undefined,
    body: row.body_style ?? undefined,
    mileage: row.mileage_km != null ? `${row.mileage_km} km` : undefined,
    color: row.exterior_color ?? undefined,
    brand: row.make ?? undefined,
    condition: row.vehicle_condition ?? undefined,
    description: buildDescription(row),
    keywords: buildKeywords(row),
    source_url: row.source_url ?? undefined,
  };

  const created = await cars.insert(car as Car);
  await discoveredVehicles.markPublished(vehicleId, created.id, options.actor);
  await discoveryDecisions.add(vehicleId, 'published', options.actor, `Created car #${created.id}`);
  invalidateCarCache();
  log(`published vehicle ${vehicleId} as car ${created.id} by ${options.actor}`);

  return { ok: true, carId: created.id };
}

function resolveCategory(requested: string | undefined, bodyStyle: string | null, allowed: string[]): string | null {
  const asked = (requested ?? '').trim().toLowerCase();
  if (asked && allowed.includes(asked)) return asked;

  const body = (bodyStyle ?? '').toLowerCase();
  const map: Record<string, string> = {
    suv: 'suv',
    sedan: 'sedan',
    saloon: 'sedan',
    hatchback: 'hatchback',
    pickup: 'pickup',
    truck: 'pickup',
    mpv: 'mpv',
    minivan: 'mpv',
    van: 'mpv',
    city: 'city',
  };
  for (const [needle, category] of Object.entries(map)) {
    if (body.includes(needle) && allowed.includes(category)) return category;
  }
  return null;
}

function buildName(row: DiscoveredVehicleRow): string {
  const parts = [row.make, row.model].filter(Boolean) as string[];
  const base = parts.join(' ').trim() || row.source_title || 'Imported vehicle';
  return row.variant && !base.toLowerCase().includes(row.variant.toLowerCase())
    ? `${base} ${row.variant}`.slice(0, 120)
    : base.slice(0, 120);
}

/** A factual description: only specifications the source actually stated. */
function buildDescription(row: DiscoveredVehicleRow): string {
  const lines: string[] = [];
  if (row.model_year) lines.push(`${row.model_year} model`);
  if (row.powertrain_type === 'BEV') lines.push('Battery electric (BEV)');
  if (row.body_style) lines.push(row.body_style);
  if (row.drivetrain) lines.push(row.drivetrain);
  if (row.battery_capacity_kwh != null) lines.push(`Battery ${row.battery_capacity_kwh} kWh`);
  if (row.electric_range_km != null) lines.push(`Range ${row.electric_range_km} km`);
  if (row.motor_power_kw != null) lines.push(`Motor ${row.motor_power_kw} kW`);
  if (row.charging_specifications) lines.push(`Charging: ${row.charging_specifications}`);
  if (row.mileage_km != null) lines.push(`Mileage ${row.mileage_km} km`);
  if (row.exterior_color) lines.push(`Colour: ${row.exterior_color}`);
  return lines.join('. ');
}

function buildKeywords(row: DiscoveredVehicleRow): string {
  return [
    row.make,
    row.model,
    row.variant,
    row.model_year != null ? String(row.model_year) : null,
    'electric',
    'EV',
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 200);
}
