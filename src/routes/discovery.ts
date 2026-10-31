import { Router } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { config } from '../config';
import {
  discoveredVehicles,
  discoveryDecisions,
  discoveryErrors,
  discoveryLinks,
  discoveryRuns,
  discoverySources,
} from '../db/discovery';
import { settings } from '../db/settings';
import {
  importCandidateUrls,
  publishVehicle,
  registerSources,
  runDiscoveryAll,
  syncSource,
} from '../services/discovery/sync';
import { DISCOVERY_PROVIDERS, getProvider, searchCapabilityOf } from '../services/discovery/providers';
import { listSearchSources, searchVehicleSources } from '../services/discovery/search';
import { EXPORT_COLUMNS, IMPORT_COLUMNS, parseCsv, toCsv } from '../services/discovery/csv';
import { isCatalogEligible } from '../services/discovery/normalize';
import { clearRobotsCache } from '../lib/robots';
import { isOwnedImage, removeStoredImages } from '../lib/storage';
import type { PowertrainType } from '../services/discovery/types';

/**
 * Discovery API.
 *
 * Everything that reads or changes a discovery record is behind `requireAdmin`.
 * The public site has no route into this subsystem: the only way a discovery
 * reaches customers is `publishVehicle`, which writes an ordinary `cars` row and
 * is itself admin-only.
 */

export const discoveryRouter = Router();

/** The administrator's action is recorded as the actor on every decision. */
const ACTOR = 'admin';

/** Settings key holding the advisory RWF reference range shown beside source prices. */
const REFERENCE_PRICE_KEY = 'discovery.reference_prices';

/**
 * Makes sure every registered adapter has a row in `discovery_sources`.
 *
 * A source's enabled flag, last error and run history all live on that row, so
 * without it the "enable" switch would silently change nothing. Registration is
 * idempotent and never re-enables a source; it is done lazily by the admin
 * routes because a serverless deployment has no startup hook to do it in.
 */
async function ensureSourcesRegistered(): Promise<void> {
  const known = new Set((await discoverySources.all()).map((row) => row.source_key));
  if (DISCOVERY_PROVIDERS.every((provider) => known.has(provider.key))) return;
  await registerSources();
}

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

function intOf(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** Reads a stored config but replaces secret header values with a marker. */
function maskConfig(raw: string | null): Record<string, unknown> {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = (JSON.parse(raw ?? '{}') as Record<string, unknown>) ?? {};
  } catch {
    parsed = {};
  }
  const out: Record<string, unknown> = { ...parsed };
  if (parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)) {
    const headers: Record<string, string> = {};
    for (const key of Object.keys(parsed.headers as Record<string, unknown>)) headers[key] = '••••••';
    out.headers = headers;
  }
  return out;
}

function safeJsonArray(raw: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** The most photos one discovery draft may hold. */
const MAX_DISCOVERY_IMAGES = 20;

/** Image references this deployment owns (the only ones safe to delete). */
function ownedImageRefs(raw: string | null): string[] {
  return safeJsonArray(raw).filter(
    (value): value is string => typeof value === 'string' && isOwnedImage(value)
  );
}

/**
 * Validates an administrator's photo list without rewriting it.
 *
 * A source URL may be kept (the admin chose it) and an uploaded photo is a path
 * this deployment owns. Anything else — a `data:` URL, a script URL, a blank
 * entry — is refused rather than silently dropped, so the saved list is exactly
 * what the administrator saw.
 */
function parseDiscoveryImages(raw: unknown): { images?: string[]; error?: string } {
  if (!Array.isArray(raw)) return { error: 'images must be an array' };
  if (raw.length > MAX_DISCOVERY_IMAGES) {
    return { error: `At most ${MAX_DISCOVERY_IMAGES} images are allowed` };
  }

  const images: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const value = raw[i];
    if (typeof value !== 'string') return { error: `Image ${i + 1} is not a URL` };
    const url = value.trim();
    if (!url) return { error: `Image ${i + 1} is empty` };

    const owned =
      (url.startsWith('/images/cars/') || url.startsWith('/images/hero/')) &&
      !url.includes('..') &&
      !/\s/.test(url);
    const remote = /^https?:\/\/\S+$/i.test(url);
    if (!owned && !remote) {
      return { error: `Image ${i + 1} must be an uploaded photo or an http(s) URL` };
    }
    if (!seen.has(url)) {
      seen.add(url);
      images.push(url);
    }
  }
  return { images };
}

/** Best-effort deletion of stored copies no longer referenced by any row. */
async function deleteOwnedImagesUnlessKept(raw: string | null, keep: Set<string>): Promise<void> {
  const refs = ownedImageRefs(raw).filter((ref) => !keep.has(ref));
  if (refs.length) await removeStoredImages(refs);
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

discoveryRouter.get('/overview', requireAdmin, async (_req, res) => {
  await ensureSourcesRegistered();
  const [counts, sources, runs, errors, referencePrices] = await Promise.all([
    discoveredVehicles.statusCounts(),
    discoverySources.all(),
    discoveryRuns.recent(undefined, 15),
    discoveryErrors.recent(25),
    settings.get<Record<string, unknown>>(REFERENCE_PRICE_KEY, null),
  ]);

  res.json({
    enabled: config.discovery.enabled,
    allowedPowertrains: config.discovery.allowedPowertrains,
    counts: {
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      byStatus: counts,
      // Everything priced-but-not-published plus everything awaiting a price:
      // the administrator's actual outstanding work.
      awaitingPrice:
        (counts.DISCOVERED ?? 0) + (counts.NEEDS_DATA ?? 0) + (counts.VERIFIED ?? 0),
      approving: (counts.PRICED ?? 0) + (counts.APPROVED ?? 0),
      published: counts.PUBLISHED ?? 0,
      duplicates: counts.POSSIBLE_DUPLICATE ?? 0,
    },
    sources: sources.map((row) => ({
      key: row.source_key,
      name: row.display_name,
      tier: row.tier,
      enabled: row.enabled === 1,
      status: row.status,
      lastError: row.last_error,
      lastSuccessAt: row.last_success_at,
      runnable: getProvider(row.source_key)?.isConfigured() ?? false,
      accessMode: row.access_mode,
    })),
    recentRuns: runs,
    recentErrors: errors,
    referencePrices,
  });
});

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

discoveryRouter.get('/sources', requireAdmin, async (_req, res) => {
  await ensureSourcesRegistered();
  const rows = await discoverySources.all();
  const byKey = new Map(rows.map((row) => [row.source_key, row]));

  // Every registered adapter is listed, whether or not it has a database row
  // yet, so a newly added integration is visible instead of silently missing.
  const sources = DISCOVERY_PROVIDERS.map((provider) => {
    const row = byKey.get(provider.key);
    return {
      key: provider.key,
      name: provider.displayName,
      kind: provider.kind,
      tier: provider.tier,
      baseUrl: provider.baseUrl,
      language: row?.language ?? provider.language,
      country: row?.country ?? provider.country,
      accessMode: provider.accessMode,
      robotsPolicy: provider.robotsPolicy,
      capability: provider.capabilities ?? null,
      search: searchCapabilityOf(provider),
      accessNote: provider.accessNote,
      licenseNote: provider.licenseNote,
      runnable: provider.isConfigured(),
      enabled: row ? row.enabled === 1 : false,
      status: row?.status ?? 'pending',
      lastError: row?.last_error ?? null,
      lastAttemptAt: row?.last_attempt_at ?? null,
      lastSuccessAt: row?.last_success_at ?? null,
      config: maskConfig(row?.config_json ?? null),
    };
  });

  res.json({ sources });
});

/** Re-reads the adapter registry into the database (idempotent). */
discoveryRouter.post('/sources/refresh', requireAdmin, async (_req, res) => {
  await registerSources();
  clearRobotsCache();
  res.json({ ok: true, sources: DISCOVERY_PROVIDERS.map((p) => p.key) });
});

discoveryRouter.patch('/sources/:key', requireAdmin, async (req, res) => {
  const key = String(req.params.key);

  const provider = getProvider(key);
  if (!provider) return res.status(404).json({ error: `Unknown source: ${key}` });

  await ensureSourcesRegistered();

  const body = (req.body ?? {}) as { enabled?: unknown; config?: unknown };

  if (body.enabled !== undefined) {
    const enabled = body.enabled === true || body.enabled === 'true' || body.enabled === 1;
    if (enabled && !provider.isConfigured()) {
      return res.status(400).json({
        error: 'This source cannot run on this deployment.',
        accessNote: provider.accessNote,
      });
    }
    await discoverySources.setEnabled(key, enabled);
  }

  if (body.config !== undefined) {
    if (body.config === null || typeof body.config !== 'object' || Array.isArray(body.config)) {
      return res.status(400).json({ error: 'config must be an object' });
    }
    await discoverySources.updateConfig(key, body.config);
  }

  const row = await discoverySources.get(key);
  res.json({
    ok: true,
    source: row
      ? { key: row.source_key, enabled: row.enabled === 1, config: maskConfig(row.config_json) }
      : null,
  });
});

discoveryRouter.post('/sources/:key/run', requireAdmin, async (req, res) => {
  const key = String(req.params.key);
  // Looked up in the live registry rather than a set built at load time, so an
  // adapter registered later (including by a test) is immediately reachable.
  if (!getProvider(key)) return res.status(404).json({ error: `Unknown source: ${key}` });
  // Run state is written onto the source's row, so make sure it exists first.
  await ensureSourcesRegistered();
  try {
    // `force` because an administrator pressing "run" on a disabled source is an
    // explicit instruction; the switch governs the schedule, not the button.
    const outcome = await syncSource(key, { trigger: 'admin', force: true });
    return res.json({ outcome });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

discoveryRouter.post('/run', requireAdmin, async (_req, res) => {
  try {
    await registerSources();
    const outcomes = await runDiscoveryAll('admin');
    return res.json({ outcomes });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

/* ------------------------------------------------------------------ */
/* Search & Import                                                     */
/* ------------------------------------------------------------------ */

/**
 * Keyword search across configured sources.
 *
 * `meta=1` returns only the provenance block without reading any source, so the
 * tab can say up front which sources are live, which are filtered pages, and
 * which are skipped (and why), before a search is actually run.
 */
discoveryRouter.get('/search', requireAdmin, async (req, res) => {
  await ensureSourcesRegistered();
  const query = req.query as Record<string, unknown>;

  const selected = text(query.sources);
  const sourceKeys = selected
    ? selected.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;

  const limits = {
    maxSources: config.discovery.search.maxSources,
    maxResults: config.discovery.search.maxResults,
    maxPerSource: config.discovery.search.maxPerSource,
    maxPagesPerSource: config.discovery.search.maxPagesPerSource,
    maxImportBatch: config.discovery.search.maxImportBatch,
  };

  try {
    if (query.meta === '1' || query.meta === 'true') {
      return res.json({ sources: await listSearchSources(sourceKeys), limits });
    }

    const allPowertrains = query.allPowertrains === 'true' || query.allPowertrains === '1';
    const result = await searchVehicleSources(
      {
        q: text(query.q) ?? '',
        make: text(query.make),
        model: text(query.model),
        yearFrom: intOf(query.yearFrom),
        yearTo: intOf(query.yearTo),
        // undefined keeps the BEV default; an empty list means "any powertrain".
        powertrains: allPowertrains ? [] : undefined,
        limit: intOf(query.limit) ?? undefined,
      },
      { sourceKeys }
    );

    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Imports chosen search results as drafts.
 *
 * The client sends only `{ sourceKey, sourceUrl }`. The server re-fetches the
 * URL through the normal robots-respecting fetch layer, re-extracts the vehicle
 * and runs it through the same ingest path a scheduled run uses. Nothing is
 * priced, approved or published here.
 */
discoveryRouter.post('/search/import', requireAdmin, async (req, res) => {
  const body = (req.body ?? {}) as { items?: unknown };
  const raw = Array.isArray(body.items) ? body.items : [];
  const items = raw
    .map((entry) => {
      const record = (entry ?? {}) as Record<string, unknown>;
      return { sourceKey: text(record.sourceKey) ?? '', sourceUrl: text(record.sourceUrl) ?? '' };
    })
    .filter((item) => item.sourceKey && item.sourceUrl);

  if (!items.length) {
    return res.status(400).json({ error: 'No listings selected.' });
  }
  if (items.length > config.discovery.search.maxImportBatch) {
    return res.status(400).json({
      error: `At most ${config.discovery.search.maxImportBatch} listings can be imported at once.`,
      maxImportBatch: config.discovery.search.maxImportBatch,
    });
  }

  try {
    await ensureSourcesRegistered();
    const results = await importCandidateUrls(items);
    const count = (outcome: string): number => results.filter((r) => r.outcome === outcome).length;
    return res.json({
      results,
      summary: {
        total: results.length,
        imported: count('imported'),
        updated: count('updated'),
        unchanged: count('unchanged'),
        duplicates: count('duplicate'),
        ineligible: count('ineligible'),
        invalid: count('invalid'),
        blocked: count('blocked'),
        refused: count('refused'),
        errors: count('error'),
      },
    });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

/* ------------------------------------------------------------------ */
/* Vehicles                                                            */
/* ------------------------------------------------------------------ */

discoveryRouter.get('/vehicles', requireAdmin, async (req, res) => {
  const query = req.query as Record<string, unknown>;
  const status = text(query.status);
  const rows = await discoveredVehicles.list({
    reviewStatus: status ? status.split(',').map((s) => s.trim().toUpperCase()) : undefined,
    duplicatesOnly: query.duplicates === 'true',
    search: text(query.search) ?? undefined,
    limit: intOf(query.limit) ?? 100,
    offset: intOf(query.offset) ?? 0,
  });

  res.json({
    count: rows.length,
    vehicles: rows.map((row) => ({
      ...row,
      // Parsed here so a client never has to JSON-parse a string field, and a
      // malformed value degrades to an empty list rather than a crash.
      images: safeJsonArray(row.images_json),
      incompleteFields: safeJsonArray(row.incomplete_fields),
    })),
  });
});

discoveryRouter.get('/vehicles/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });

  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });

  const [links, decisions] = await Promise.all([
    discoveryLinks.forVehicle(id),
    discoveryDecisions.forVehicle(id),
  ]);

  const duplicateOf = row.duplicate_of_id ? await discoveredVehicles.get(row.duplicate_of_id) : null;
  const duplicateCandidates =
    row.review_status === 'POSSIBLE_DUPLICATE'
      ? (await discoveredVehicles.findByIdentity(row.make)).filter((r) => r.id !== id).slice(0, 5)
      : [];

  res.json({
    vehicle: {
      ...row,
      images: safeJsonArray(row.images_json),
      incompleteFields: safeJsonArray(row.incomplete_fields),
    },
    sourceLinks: links,
    decisions,
    duplicateOf: duplicateOf
      ? {
          id: duplicateOf.id,
          make: duplicateOf.make,
          model: duplicateOf.model,
          variant: duplicateOf.variant,
          modelYear: duplicateOf.model_year,
          sourceUrl: duplicateOf.source_url,
        }
      : null,
    duplicateCandidates: duplicateCandidates.map((c) => ({
      id: c.id,
      make: c.make,
      model: c.model,
      variant: c.variant,
      modelYear: c.model_year,
      sourceUrl: c.source_url,
    })),
  });
});

/** Fields an administrator may correct by hand. Everything else stays source-owned. */
const EDITABLE_FIELDS: Array<[string, 'text' | 'int' | 'num']> = [
  ['make', 'text'],
  ['model', 'text'],
  ['variant', 'text'],
  ['modelYear', 'int'],
  ['vin', 'text'],
  ['powertrainType', 'text'],
  ['vehicleCondition', 'text'],
  ['bodyStyle', 'text'],
  ['vehicleType', 'text'],
  ['transmission', 'text'],
  ['mileageKm', 'int'],
  ['batteryCapacityKwh', 'num'],
  ['electricRangeKm', 'int'],
  ['motorPowerKw', 'num'],
  ['chargingSpecifications', 'text'],
  ['exteriorColor', 'text'],
  ['interiorColor', 'text'],
  ['seatCount', 'int'],
  ['drivetrain', 'text'],
  ['availabilityStatus', 'text'],
];

discoveryRouter.patch('/vehicles/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });
  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });

  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [field, kind] of EDITABLE_FIELDS) {
    if (!(field in body)) continue;
    const raw = body[field];
    if (raw === '' || raw === null || raw === undefined) {
      // An explicit blank clears the field. This is the one place a null is
      // allowed to overwrite a value, because a person typed it.
      patch[field] = null;
      continue;
    }
    patch[field] = kind === 'int' ? intOf(raw) : kind === 'num' ? Number(raw) : text(raw);
  }

  // `availability_status` is NOT NULL: a blank means "we do not know where it
  // is", which is the column's own default value, not a null.
  if ('availabilityStatus' in patch && patch.availabilityStatus === null) {
    patch.availabilityStatus = 'availability_unknown';
  }

  const changed = await discoveredVehicles.update(id, patch);
  await discoveryDecisions.add(id, 'edited', ACTOR, `Updated: ${Object.keys(patch).join(', ') || 'nothing'}`);

  res.json({ ok: true, changed, vehicle: await discoveredVehicles.get(id) });
});

/**
 * Replaces the draft's photo list.
 *
 * The administrator can delete a wrong photo or swap in one they own. The list
 * is saved as a whole so the first entry is always the primary image and the
 * `images_stored` flag describes the saved list, not an earlier import. Stored
 * copies that are no longer referenced are deleted; source URLs are only ever
 * forgotten, never fetched or copied by this route.
 */
discoveryRouter.put('/vehicles/:id/images', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });

  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });
  if (row.published_car_id) {
    return res.status(400).json({
      error: 'This draft is already published. Delete or replace photos on the inventory item instead.',
    });
  }

  const body = (req.body ?? {}) as { images?: unknown };
  const parsed = parseDiscoveryImages(body.images);
  if (!parsed.images) return res.status(400).json({ error: parsed.error ?? 'Invalid images' });

  const images = parsed.images;
  const next = new Set(images);
  const old = ownedImageRefs(row.images_json);
  const stored = images.some((url) => isOwnedImage(url)) ? 1 : 0;

  const changed = await discoveredVehicles.update(id, {
    images,
    primaryImage: images[0] ?? null,
    imagesStored: stored,
  });

  await removeStoredImages(old.filter((ref) => !next.has(ref)));
  if (changed) {
    await discoveryDecisions.add(id, 'images_updated', ACTOR, `${images.length} photo(s) saved`);
  }

  res.json({ ok: true, changed, images, primaryImage: images[0] ?? null, imagesStored: stored });
});

/** Manual price entry — the only path that writes a retail price. */
discoveryRouter.post('/vehicles/:id/price', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });

  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });

  const body = (req.body ?? {}) as { retailPriceRwf?: unknown; reference?: unknown };
  const price = intOf(body.retailPriceRwf);

  if (price !== null && price <= 0) {
    return res.status(400).json({ error: 'A retail price must be greater than zero' });
  }

  if (price === null) {
    // Clearing the price is allowed: it returns the vehicle to unpriced, and the
    // record stays unpublished because publishing requires a price.
    await discoveredVehicles.setRetailPrice(id, 0);
    await discoveredVehicles.setReviewStatus(id, row.model_year && row.battery_capacity_kwh ? 'DISCOVERED' : 'NEEDS_DATA');
    await discoveryDecisions.add(id, 'price_cleared', ACTOR, null);
    return res.json({ ok: true, retailPriceRwf: 0 });
  }

  await discoveredVehicles.setRetailPrice(id, price);

  if (body.reference && typeof body.reference === 'object') {
    const ref = body.reference as Record<string, unknown>;
    await discoveredVehicles.setReviewStatus(id, 'PRICED', {
      reference_price_min_rwf: intOf(ref.minRwf),
      reference_price_max_rwf: intOf(ref.maxRwf),
      reference_price_label: text(ref.label),
    });
  } else {
    await discoveredVehicles.setReviewStatus(id, 'PRICED');
  }

  await discoveryDecisions.add(id, 'price_set', ACTOR, `${price} RWF`);
  res.json({ ok: true, retailPriceRwf: price });
});

discoveryRouter.post('/vehicles/:id/approve', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });

  if (!isCatalogEligible((row.powertrain_type ?? 'UNKNOWN') as PowertrainType, config.discovery.allowedPowertrains)) {
    return res.status(400).json({
      error: `Cannot approve: powertrain ${row.powertrain_type ?? 'unknown'} is not in the allowed catalog`,
    });
  }
  if (!row.retail_price_rwf || row.retail_price_rwf <= 0) {
    return res.status(400).json({ error: 'Set a retail price before approving' });
  }
  if (row.duplicate_of_id != null && row.duplicate_decision == null) {
    return res.status(400).json({ error: 'Resolve the duplicate review before approving' });
  }

  await discoveredVehicles.setReviewStatus(id, 'APPROVED', {
    approved_by: ACTOR,
    approved_at: new Date().toISOString(),
  });
  await discoveryDecisions.add(id, 'approved', ACTOR, null);
  res.json({ ok: true });
});

discoveryRouter.post('/vehicles/:id/reject', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });
  if (row.review_status === 'PUBLISHED') {
    return res.status(400).json({
      error: 'A published vehicle cannot be rejected. Remove or archive the inventory item instead.',
    });
  }

  const reason = text((req.body as { reason?: unknown })?.reason);
  await discoveredVehicles.setReviewStatus(id, 'REJECTED', { rejected_reason: reason });
  await discoveryDecisions.add(id, 'rejected', ACTOR, reason);
  res.json({ ok: true });
});

/**
 * Publishes an approved, priced vehicle into the public inventory.
 *
 * Publishing is the only action that can put a discovery in front of customers,
 * and it is a separate, explicit call so a mis-click elsewhere cannot cause it.
 */
discoveryRouter.post('/vehicles/:id/publish', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });

  const body = (req.body ?? {}) as { category?: unknown };
  const result = await publishVehicle(id, { actor: ACTOR, category: text(body.category) ?? undefined });
  if (!result.ok) return res.status(400).json({ error: result.error ?? 'Publish failed' });
  res.json({ ok: true, carId: result.carId });
});

/** Records the administrator's decision on a flagged duplicate. */
discoveryRouter.post('/vehicles/:id/duplicate', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });

  const body = (req.body ?? {}) as { decision?: unknown; duplicateOfId?: unknown };
  const decision = text(body.decision);
  const duplicateOfId = intOf(body.duplicateOfId) ?? row.duplicate_of_id;

  if (decision === 'duplicate') {
    if (!duplicateOfId) {
      return res.status(400).json({ error: 'duplicateOfId is required when confirming a duplicate' });
    }
    if (duplicateOfId === id) return res.status(400).json({ error: 'A vehicle cannot duplicate itself' });

    const canonical = await discoveredVehicles.get(duplicateOfId);
    if (!canonical) return res.status(404).json({ error: 'The duplicate target does not exist' });

    // Move this record's source links onto the canonical record, then delete the
    // row, so one physical car never appears twice in the review queue.
    const links = await discoveryLinks.forVehicle(id);
    for (const link of links) await discoveryLinks.reassign(link.id, duplicateOfId);
    await discoveryLinks.removeForVehicle(id);
    await discoveredVehicles.markSeen(duplicateOfId);
    await discoveryDecisions.add(duplicateOfId, 'duplicate_confirmed', ACTOR, `Absorbed discovery #${id} (${row.source_url ?? 'no source url'})`);
    await deleteOwnedImagesUnlessKept(row.images_json, new Set(ownedImageRefs(canonical.images_json)));
    await discoveredVehicles.remove(id);
    return res.json({ ok: true, removed: true, canonicalId: duplicateOfId });
  }

  if (decision === 'distinct') {
    await discoveredVehicles.setDuplicate(id, null, row.duplicate_score, 'distinct');
    await discoveredVehicles.setReviewStatus(id, row.retail_price_rwf ? 'PRICED' : 'DISCOVERED');
    await discoveryDecisions.add(id, 'duplicate_dismissed', ACTOR, 'Confirmed as a distinct vehicle');
    return res.json({ ok: true, removed: false });
  }

  return res.status(400).json({ error: "decision must be 'duplicate' or 'distinct'" });
});

discoveryRouter.delete('/vehicles/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await discoveredVehicles.get(id);
  if (!row) return res.status(404).json({ error: 'Vehicle not found' });
  if (row.published_car_id) {
    return res.status(400).json({
      error: 'This vehicle was published; remove or archive the inventory item instead.',
    });
  }
  await deleteOwnedImagesUnlessKept(row.images_json, new Set());
  await discoveredVehicles.remove(id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Runs, errors, reference prices                                      */
/* ------------------------------------------------------------------ */

discoveryRouter.get('/runs', requireAdmin, async (req, res) => {
  const query = req.query as Record<string, unknown>;
  res.json({ runs: await discoveryRuns.recent(text(query.source) ?? undefined, intOf(query.limit) ?? 50) });
});

discoveryRouter.get('/errors', requireAdmin, async (req, res) => {
  res.json({ errors: await discoveryErrors.recent(intOf((req.query as Record<string, unknown>).limit) ?? 100) });
});

discoveryRouter.delete('/errors', requireAdmin, async (_req, res) => {
  res.json({ cleared: await discoveryErrors.clear() });
});

discoveryRouter.get('/reference-prices', requireAdmin, async (_req, res) => {
  res.json({ referencePrices: await settings.get<Record<string, unknown>>(REFERENCE_PRICE_KEY, null) });
});

discoveryRouter.put('/reference-prices', requireAdmin, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const value = {
    minRwf: intOf(body.minRwf),
    maxRwf: intOf(body.maxRwf),
    label: text(body.label),
    note: text(body.note),
    updatedAt: new Date().toISOString(),
  };
  await settings.set(REFERENCE_PRICE_KEY, value);
  res.json({ ok: true, referencePrices: value });
});

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

discoveryRouter.get('/export.csv', requireAdmin, async (req, res) => {
  const status = text((req.query as Record<string, unknown>).status);
  const rows = await discoveredVehicles.list({
    reviewStatus: status ? status.split(',').map((s) => s.trim().toUpperCase()) : undefined,
    limit: 500,
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="discovery-${new Date().toISOString().slice(0, 10)}.csv"`
  );
  res.send(toCsv(rows as unknown as Array<Record<string, unknown>>, EXPORT_COLUMNS));
});

/**
 * CSV import.
 *
 * Every imported row lands as a draft: the review status is derived from the
 * data, never taken from the file, and nothing is published. A retail price in
 * the file is honoured because pasting it in is an explicit administrative act,
 * but the row still stops at `PRICED` until somebody approves and publishes it.
 */
discoveryRouter.post('/import.csv', requireAdmin, async (req, res) => {
  const body = (req.body ?? {}) as { csv?: unknown; sourceKey?: unknown };
  const csvText = typeof body.csv === 'string' ? body.csv : '';
  if (!csvText.trim()) {
    return res.status(400).json({ error: 'Send the file as {"csv": "<text>"}' });
  }

  const { records, unknownHeaders } = parseCsv(csvText, IMPORT_COLUMNS);
  if (!records.length) return res.status(400).json({ error: 'No data rows found' });

  const sourceKey = text(body.sourceKey) ?? 'admin-csv';
  const sourceName = getProvider(sourceKey)?.displayName ?? 'Administrator CSV import';

  const errors: Array<{ row: number; message: string }> = [];
  let imported = 0;
  let skippedIneligible = 0;
  let invalid = 0;

  for (const [index, record] of records.entries()) {
    const rowNumber = index + 2; // 1-based, and the header is line 1.
    const make = text(record.make);
    const model = text(record.model);
    if (!make && !model) {
      invalid += 1;
      errors.push({ row: rowNumber, message: 'No make or model' });
      continue;
    }

    const powertrain = (text(record.powertrain_type) ?? '').toUpperCase();
    if (!isCatalogEligible(powertrain as PowertrainType, config.discovery.allowedPowertrains)) {
      skippedIneligible += 1;
      errors.push({
        row: rowNumber,
        message: `Powertrain "${powertrain || 'blank'}" is not eligible for this catalog`,
      });
      continue;
    }

    const sourceUrl = text(record.source_url) ?? `csv://${sourceKey}/${rowNumber}`;
    const retail = intOf(record.retail_price_rwf);

    const { id } = await discoveredVehicles.upsert({
      make,
      model,
      variant: text(record.variant),
      modelYear: intOf(record.model_year),
      vin: text(record.vin),
      powertrainType: powertrain,
      vehicleCondition: text(record.vehicle_condition),
      bodyStyle: text(record.body_style),
      transmission: text(record.transmission),
      batteryCapacityKwh: record.battery_capacity_kwh ? Number(record.battery_capacity_kwh) : null,
      electricRangeKm: intOf(record.electric_range_km),
      motorPowerKw: record.motor_power_kw ? Number(record.motor_power_kw) : null,
      mileageKm: intOf(record.mileage_km),
      exteriorColor: text(record.exterior_color),
      interiorColor: text(record.interior_color),
      seatCount: intOf(record.seat_count),
      drivetrain: text(record.drivetrain),
      sourcePrice: record.source_price ? Number(record.source_price) : null,
      sourceCurrency: text(record.source_currency),
      sourceKey,
      sourceName,
      sourceUrl,
      externalId: sourceUrl,
      availabilityStatus: text(record.availability_status) ?? 'availability_unknown',
      reviewStatus: retail && retail > 0 ? 'PRICED' : 'DISCOVERED',
      verificationStatus: 'unverified',
    });

    if (retail && retail > 0) await discoveredVehicles.setRetailPrice(id, retail);
    await discoveryDecisions.add(id, 'csv_imported', ACTOR, `Row ${rowNumber}`);
    imported += 1;
  }

  res.status(201).json({
    imported,
    skippedIneligible,
    invalid,
    errors,
    unknownHeaders,
    acceptedColumns: IMPORT_COLUMNS,
  });
});
