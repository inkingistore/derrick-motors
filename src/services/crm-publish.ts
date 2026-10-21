import { sql } from '../db/connection';
import { cars } from '../db/cars';
import { activity, DEFAULT_ACTOR } from '../db/activity';
import { vehicleModels } from '../db/vehicle-models';
import { physicalVehicles } from '../db/physical-vehicles';
import { dealerOffers, DEFAULT_STALE_AFTER_DAYS } from '../db/dealer-offers';
import { offerPhotos } from '../db/offer-photos';
import { copyPrivateToPublic } from '../lib/storage';
import { invalidateCarCache } from './inventory';
import { settings } from '../db/settings';
import type { Car } from '../types';
import type { VehicleModel } from './crm-types';

/**
 * The S8 publish gate: one canonical model becomes one public `cars` row.
 *
 * This is the *only* code in the CRM that writes `cars`, and it is reachable only
 * from an authenticated admin route (`POST /api/crm/vehicle-models/:id/publish`).
 * It exists to make four distinctions impossible to accidentally collapse:
 *
 *  - **Model ≠ physical vehicle ≠ offer ≠ public listing.** A `vehicle_models`
 *    row is the canonical thing; one or more `physical_vehicles` are the actual
 *    units; `dealer_offers` are what dealers ask; the `cars` row is what the
 *    public sees. Publication publishes **the model**, never an individual
 *    dealer's offer (C2, C5).
 *
 *  - **One public listing per model.** The gate refuses a second publish while
 *    `published_car_id` is set, so "create a listing" cannot silently accumulate
 *    duplicates for the same canonical model. Idempotent: publishing an
 *    already-published model returns the existing `carId` rather than creating a
 *    second row (mirrors `publishVehicle`, `src/services/discovery/sync.ts:853`).
 *
 *  - **`asking_price` never becomes the public price (C4).** The public price is
 *    `vehicle_models.listing_price_rwf` — the administrator's own number — and is
 *    refused unless it is a positive integer (OD-7). A dealer's asking price is
 *    internal and is never read here.
 *
 *  - **`cars.status` is never repurposed (C31).** The published row gets the
 *    existing default, `available`. Availability *caution* is **derived at read
 *    time** (OD-1), never stored as a status; withdrawal (OD-14) flips
 *    `publication_status` and excludes the row from the feed, never touching
 *    `cars.status` and never deleting the row.
 *
 * Unknown-field safety: the row is built as an explicit **allow-list** and written
 * through the `cars` repository, never through `POST /api/cars` — that route
 * silently drops fields it does not know (`src/routes/cars.ts:40-52`), which would
 * lose the model linkage and any future field (§6.8 risk 3, §S1-3 R6).
 */

export interface PublishResult {
  ok: boolean;
  carId?: number;
  error?: string;
}

export interface PublishOptions {
  actor?: string;
  /** Overrides the model's `listing_price_rwf` for this publish, if provided. */
  priceRwf?: number | null;
  /** Admin-chosen category; resolved against the site categories when omitted. */
  category?: string;
}

/** The optional, derived field the public read path adds for a published model (OD-1). */
export const AVAILABILITY_CAUTION = 'Contact Derrick Motors to confirm availability.';

/**
 * Whether a model may be published, and why not when it may not.
 *
 * Kept as a pure function of its inputs so the admin UI, the route and the tests
 * all read the same rule instead of re-deriving it.
 */
export interface PublishCheck {
  ok: boolean;
  reasons: string[];
}

export async function checkPublishable(model: VehicleModel): Promise<PublishCheck> {
  const reasons: string[] = [];

  if (model.archivedAt) reasons.push('The model is archived.');
  if (vehicleModels.isPublicationBlocked(model)) {
    reasons.push('Resolve the duplicate review before publishing.');
  }
  if (!model.listingPriceRwf || model.listingPriceRwf <= 0) {
    reasons.push('A listing price is required before publishing.');
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Publishes a canonical model as exactly one public `cars` row.
 *
 * Refuses, rather than guessing, in the same spirit as `publishVehicle`: an
 * unresolved duplicate review, a missing price, an archived model, or no eligible
 * category all stop the publish with a readable reason.
 */
export async function publishModel(modelId: number, options: PublishOptions = {}): Promise<PublishResult> {
  const actor = options.actor ?? DEFAULT_ACTOR;
  const model = await vehicleModels.get(modelId);
  if (!model) return { ok: false, error: 'Vehicle model not found' };

  // One public listing per model: already published is not an error, it is the
  // same answer as before, so the caller cannot create a duplicate by retrying.
  if (model.publishedCarId) {
    return { ok: true, carId: model.publishedCarId };
  }

  if (model.archivedAt) {
    return { ok: false, error: 'Cannot publish an archived model' };
  }

  if (vehicleModels.isPublicationBlocked(model)) {
    return { ok: false, error: 'Resolve the duplicate review before publishing' };
  }

  const price = options.priceRwf ?? model.listingPriceRwf;
  if (price == null || !Number.isInteger(price) || price <= 0) {
    return { ok: false, error: 'A listing price is required before publishing' };
  }

  const siteSettings = await settings.loadSiteSettings();
  const category = resolveCategory(options.category, model.bodyStyle, siteSettings.categories);
  if (!category) {
    return {
      ok: false,
      error: `A category is required. Choose one of: ${siteSettings.categories.join(', ')}`,
    };
  }

  const car = buildCar(model, category, price);
  const created = await cars.insert(car as Car);

  // `markPublished` writes `published_car_id`, flips `publication_status` and
  // logs the `model_published` event itself, so this gate does not log twice.
  await vehicleModels.markPublished(modelId, created.id, actor);

  // Piece 6: the single public-disclosure point. Runs *after* the listing exists
  // and never fails the publication — a missing photo must not block a listing.
  await copyRepresentativePhotos(model.id, created.id, actor);

  invalidateCarCache();
  return { ok: true, carId: created.id };
}

/**
 * Copies a model's **explicitly chosen** representative photos into public
 * storage and writes their URLs into the published `cars` row (OD-4 / P1, OD-5).
 *
 * This is the only place a private offer photo may become public, and it is
 * reached only from `publishModel()` — i.e. only by an authenticated admin
 * publishing a model.
 *
 * Guarantees, each deliberate:
 *
 *  - **Only representative photos, and no others.** The source is
 *    `offerPhotos.representativeFor(offer.id)`, which already excludes archived
 *    photos. Nothing is inherited, so a photo can never become public merely by
 *    existing.
 *  - **Only the model's own photos.** The model → unit → offer → photo join is
 *    followed explicitly; a photo on some other model's offer is unreachable.
 *  - **Writes nothing when there is nothing to copy.** No representative photo
 *    means `cars.data` is left byte-for-byte as `buildCar()` produced it.
 *  - **Never blocks publication.** A failed copy is logged as an activity event
 *    (`offer_photo_publish_copy_failed`) and skipped; the listing stands.
 */
export async function copyRepresentativePhotos(modelId: number, carId: number, actor = DEFAULT_ACTOR): Promise<string[]> {
  const urls: string[] = [];

  try {
    const vehicles = await physicalVehicles.forModel(modelId);
    for (const vehicle of vehicles) {
      const offers = await dealerOffers.forVehicle(vehicle.id);
      for (const offer of offers) {
        const photos = await offerPhotos.representativeFor(offer.id);
        for (const photo of photos) {
          const publicUrl = await copyPrivateToPublic(photo.url);
          if (!publicUrl) {
            await activity.log({
              subjectType: 'offer_photo',
              subjectId: photo.id,
              actor,
              action: 'offer_photo_publish_copy_failed',
              detail: { modelId, carId, offerId: offer.id },
            });
            continue;
          }
          urls.push(publicUrl);
        }
      }
    }
  } catch (err) {
    // A join failure (e.g. CRM tables absent) must not fail the publication.
    console.error(`[crm-publish] representative photo copy failed: ${(err as Error).message}`);
    return urls;
  }

  if (urls.length === 0) return urls;

  const car = await cars.get(carId);
  if (!car) return urls;

  // The gallery is the ordered set; `image` is the first, which the public card
  // reads as the main photo. Written into the existing JSON blob via the `cars`
  // repository — there is no `gallery` column (R3).
  await cars.update(carId, { ...car, image: urls[0], gallery: urls });
  return urls;
}

/**
 * Withdraws a published model (OD-14, W-A).
 *
 * Keeps the `cars` row and never writes its `status` (C31). The authoritative
 * state is `publication_status = 'WITHDRAWN'`; the catalog feed excludes the row
 * while `/car/:id` still resolves — that exclusion lives in the read path.
 */
export async function withdrawModel(modelId: number, actor = DEFAULT_ACTOR): Promise<PublishResult> {
  const model = await vehicleModels.get(modelId);
  if (!model) return { ok: false, error: 'Vehicle model not found' };
  if (!model.publishedCarId) return { ok: false, error: 'Model is not published' };
  if (model.publicationStatus === 'WITHDRAWN') {
    return { ok: true, carId: model.publishedCarId };
  }

  await vehicleModels.setPublicationStatus(modelId, 'WITHDRAWN', actor);

  // The feed no longer contains the row, so the memo must not keep serving it.
  invalidateCarCache();
  return { ok: true, carId: model.publishedCarId };
}

/**
 * Builds the public `cars` row for a model as an **allow-list**.
 *
 * Every field is named deliberately. `asking_price` does not appear, and no
 * dealer contact, offer id or internal reference is copied. Existing `cars`
 * optional fields are omitted rather than set to empty strings, so a published
 * listing looks exactly like a hand-created one.
 */
function buildCar(model: VehicleModel, category: string, price: number): Omit<Car, 'id'> {
  const name = buildName(model);
  return {
    name,
    category,
    price,
    year: model.modelYear ?? null,
    location: null,
    // `status` is set to the existing default explicitly, never repurposed (C31).
    status: 'available',
    featured: false,
    fuel: powertrainLabel(model.powertrainType),
    body: model.bodyStyle ?? undefined,
    brand: model.make || undefined,
    keywords: buildKeywords(model),
  };
}

function buildName(model: VehicleModel): string {
  const base = [model.make, model.model].filter(Boolean).join(' ').trim() || 'Vehicle';
  const withVariant =
    model.variant && !base.toLowerCase().includes(model.variant.toLowerCase())
      ? `${base} ${model.variant}`
      : base;
  const withTrim =
    model.trim && !withVariant.toLowerCase().includes(model.trim.toLowerCase())
      ? `${withVariant} ${model.trim}`
      : withVariant;
  return withTrim.slice(0, 120);
}

function buildKeywords(model: VehicleModel): string | undefined {
  const parts = [model.make, model.model, model.variant, model.trim, model.powertrainType]
    .filter(Boolean)
    .map((s) => String(s).trim())
    .filter(Boolean);
  return parts.length ? parts.join(' ') : undefined;
}

/** A public-facing fuel label from the internal powertrain type. */
function powertrainLabel(powertrain: string | null): string | undefined {
  if (!powertrain) return undefined;
  const p = powertrain.trim().toUpperCase();
  if (p === 'BEV' || p === 'EV' || p === 'ELECTRIC') return 'Electric';
  return powertrain;
}

/**
 * Resolves a category the same way the discovery publish path does
 * (`src/services/discovery/sync.ts:929`), so the two gates agree on what a valid
 * category is instead of drifting.
 */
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

/**
 * Whether the CRM tables exist in this database.
 *
 * The public catalog read path calls helpers in this module, and must keep
 * working **whether or not** the CRM schema has been initialised — the
 * deployment that ships S8 has the tables, but a local database, a test that does
 * not register the schema, and the current production database do not. A missing
 * table is therefore treated as "no published models": the feed returns every car
 * and adds no caution, which is exactly the pre-S8 behaviour.
 *
 * Cached after the first answer, because the schema does not appear or disappear
 * within one process lifetime.
 */
let crmTablesKnown: boolean | null = null;

async function crmTablesPresent(): Promise<boolean> {
  if (crmTablesKnown !== null) return crmTablesKnown;
  try {
    await sql.get('SELECT 1 FROM vehicle_models LIMIT 1');
    crmTablesKnown = true;
  } catch {
    crmTablesKnown = false;
  }
  return crmTablesKnown;
}

/**
 * The `cars.id`s that are withdrawn and must be excluded from the catalog feed
 * (OD-14, W-A). A car with no publication record is never in this set, which is
 * what keeps every pre-existing listing unaffected.
 *
 * Returns an empty set when the CRM tables are absent, so the feed is unchanged.
 */
export async function withdrawnCarIds(): Promise<Set<number>> {
  if (!(await crmTablesPresent())) return new Set();
  const rows = await sql.all<{ published_car_id: number | null }>(
    "SELECT published_car_id FROM vehicle_models WHERE publication_status = 'WITHDRAWN' AND published_car_id IS NOT NULL"
  );
  return new Set(rows.map((r) => Number(r.published_car_id)).filter((n) => Number.isInteger(n) && n > 0));
}

/**
 * The availability caution for one car, or `null` when the car has no published
 * model (OD-1, Option 1A). Derived at read time — never stored on `cars`.
 *
 * A model whose representative offer is not fresh gets the caution; a car with no
 * publication record gets nothing, so existing listings are unchanged. Returns
 * `null` when the CRM tables are absent.
 */
export async function availabilityNoteFor(carId: number, staleAfterDays = DEFAULT_STALE_AFTER_DAYS): Promise<string | null> {
  if (!(await crmTablesPresent())) return null;
  const model = await modelForCar(carId);
  if (!model) return null;

  const vehicles = await physicalVehicles.list({ modelId: model.id });
  for (const vehicle of vehicles) {
    const offers = await dealerOffers.forVehicle(vehicle.id);
    if (offers.some((offer) => dealerOffers.isFresh(offer, staleAfterDays))) {
      return null;
    }
  }
  return AVAILABILITY_CAUTION;
}

/** The model that published a given `cars` row, if any. */
export async function modelForCar(carId: number): Promise<VehicleModel | null> {
  const row = await sql.get<{ id: number }>(
    'SELECT id FROM vehicle_models WHERE published_car_id = ? AND archived_at IS NULL LIMIT 1',
    [carId]
  );
  return row ? vehicleModels.get(Number(row.id)) : null;
}
