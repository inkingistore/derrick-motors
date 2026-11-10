import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { showroomPartnershipsRouter } from './showroom-partnerships';
import { ValidationError, bodyOf, optionalEnum, optionalInt, optionalMoney, optionalText, optionalUrl, optionalYear, requireBool, requireEnum, requireText, rejectUnknownFields } from '../services/crm-validation';
import { dealers, DEALER_WRITABLE_FIELDS } from '../db/dealers';
import { vehicleModels, MODEL_WRITABLE_FIELDS } from '../db/vehicle-models';
import { physicalVehicles, VEHICLE_WRITABLE_FIELDS } from '../db/physical-vehicles';
import { dealerOffers, OFFER_WRITABLE_FIELDS } from '../db/dealer-offers';
import { offerPhotos } from '../db/offer-photos';
import {
  createSignedUrl,
  removePrivateObject,
  isOwnedPrivateRef,
  SIGNED_URL_DEFAULT_TTL_SECONDS,
  SIGNED_URL_MAX_TTL_SECONDS,
  SIGNED_URL_MIN_TTL_SECONDS,
  isAllowedSignedTtl,
} from '../lib/storage';
import { activity, DEFAULT_ACTOR } from '../db/activity';
import { cachedCars } from '../services/inventory';
import { publishModel, withdrawModel } from '../services/crm-publish';
import type { Car } from '../types';
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_SUBJECTS,
  DEALER_STATUSES,
  DUPLICATE_DECISIONS,
  DUPLICATE_SCORES,
  MODEL_REVIEW_STATUSES,
  OFFER_AVAILABILITY,
  OFFER_STATUSES,
  OPERATIONAL_STATUSES,
  PUBLICATION_STATUSES,
} from '../services/crm-types';

/**
 * Internal CRM API — dealers, models, physical vehicles, offers, photos and the
 * activity log.
 *
 * Three rules hold for every route in this file:
 *
 *  - **`requireAdmin` on everything.** Authorization is a session boolean
 *    (`src/middleware/require-admin.ts:3-6`), applied per route exactly as the
 *    discovery and inventory routes do. An unauthenticated request gets 401 and
 *    no data.
 *  - **Nothing is public.** Dealers, their contacts, `asking_price`, offer
 *    photos and the activity log are internal. This router is mounted at
 *    `/api/crm`, which the public site never calls, and it exposes no
 *    publication action — the S8 gate does that separately.
 *  - **Unknown fields are rejected, not dropped.** `rejectUnknownFields` is the
 *    inverse of `POST /api/cars`, because a silently dropped internal field is a
 *    wrong record rather than a harmless omission (§5.5, risk 3 in §14).
 *
 * Photo *storage* uploads are deliberately not part of this router: under the
 * approved OD-4 design (P1) bytes live in a private bucket, and this router only
 * manages the **reference**, the representative decision, and — through
 * `GET /dealer-offers/:id/photos/previews` — short-lived **signed URLs** minted
 * on demand after the admin check. It never builds a public URL for an offer
 * photo. The bucket itself is an owner console action (`docs/STORAGE-OFFERS-BUCKET.md`).
 */

export const crmRouter = Router();
crmRouter.use(showroomPartnershipsRouter);

/** The shared admin label recorded on every activity event (C1, §9.1). */
const ACTOR = DEFAULT_ACTOR;

/**
 * Wraps an async handler so a `ValidationError` becomes a 400 with the offending
 * field, and anything else becomes a 500 without leaking internals.
 *
 * The alternative — letting a rejected promise escape — would surface as an
 * unhandled rejection rather than a response.
 */
function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof ValidationError) {
        res.status(400).json({ error: err.message, field: err.field });
        return;
      }
      next(err);
    }
  };
}

/** Parses a positive integer route parameter, or responds 400. */
function idParam(req: Request, res: Response): number | null {
  const id = optionalInt(req.params.id, 'id');
  if (id === null || id <= 0) {
    res.status(400).json({ error: 'Invalid id' });
    return null;
  }
  return id;
}

// ---------------------------------------------------------------------------
// Dealers
// ---------------------------------------------------------------------------

crmRouter.get(
  '/dealers',
  requireAdmin,
  handle(async (req, res) => {
    const status = optionalEnum(DEALER_STATUSES, req.query.status, 'status') ?? undefined;
    const includeArchived = req.query.includeArchived === 'true';
    res.json({ dealers: await dealers.list({ status, includeArchived }) });
  })
);

/** Candidate suggestions. Registered before `/:id` so the literal path wins. */
crmRouter.get(
  '/dealers/candidates',
  requireAdmin,
  handle(async (req, res) => {
    const name = requireText(req.query.name, 'name', 200);
    const excludeId = optionalInt(req.query.excludeId, 'excludeId');
    res.json({ candidates: await dealers.candidates(name, { excludeId }) });
  })
);

crmRouter.get(
  '/dealers/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const dealer = await dealers.get(id);
    if (!dealer) return void res.status(404).json({ error: 'Dealer not found' });
    res.json({ dealer });
  })
);

crmRouter.post(
  '/dealers',
  requireAdmin,
  handle(async (req, res) => {
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [...DEALER_WRITABLE_FIELDS, 'legalName', 'supportedVehicleTypes']);

    const dealer = await dealers.create(
      {
        name: requireText(body.name, 'name', 200),
        legalName: optionalText(body.legalName, 'legalName', 200),
        phone: optionalText(body.phone, 'phone', 40),
        email: optionalText(body.email, 'email', 200),
        whatsapp: optionalText(body.whatsapp, 'whatsapp', 40),
        location: optionalText(body.location, 'location', 200),
        city: optionalText(body.city, 'city', 100),
        country: optionalText(body.country, 'country', 2),
        supportedVehicleTypes: optionalText(body.supportedVehicleTypes, 'supportedVehicleTypes', 200),
        status: optionalEnum(DEALER_STATUSES, body.status, 'status') ?? 'prospect',
        notes: optionalText(body.notes, 'notes', 2000),
      },
      ACTOR
    );

    res.status(201).json({ dealer });
  })
);

crmRouter.put(
  '/dealers/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [...DEALER_WRITABLE_FIELDS, 'legalName', 'supportedVehicleTypes']);

    const updated = await dealers.update(
      id,
      {
        name: body.name === undefined ? undefined : requireText(body.name, 'name', 200),
        legalName: optionalText(body.legalName, 'legalName', 200),
        phone: optionalText(body.phone, 'phone', 40),
        email: optionalText(body.email, 'email', 200),
        whatsapp: optionalText(body.whatsapp, 'whatsapp', 40),
        location: optionalText(body.location, 'location', 200),
        city: optionalText(body.city, 'city', 100),
        notes: optionalText(body.notes, 'notes', 2000),
      },
      ACTOR
    );
    if (!updated) return void res.status(404).json({ error: 'Dealer not found' });
    res.json({ dealer: updated });
  })
);

crmRouter.post(
  '/dealers/:id/status',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['status']);

    const status = requireEnum(DEALER_STATUSES, body.status, 'status');
    const updated = await dealers.setStatus(id, status, ACTOR);
    if (!updated) return void res.status(404).json({ error: 'Dealer not found' });
    res.json({ dealer: updated });
  })
);

crmRouter.post(
  '/dealers/:id/archive',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['reason']);

    const archived = await dealers.archive(id, optionalText(body.reason, 'reason', 500), ACTOR);
    if (!archived) return void res.status(404).json({ error: 'Dealer not found' });
    res.json({ dealer: archived });
  })
);

// ---------------------------------------------------------------------------
// Vehicle models
// ---------------------------------------------------------------------------

crmRouter.get(
  '/vehicle-models',
  requireAdmin,
  handle(async (req, res) => {
    const reviewStatus = optionalEnum(MODEL_REVIEW_STATUSES, req.query.reviewStatus, 'reviewStatus') ?? undefined;
    const publicationStatus =
      optionalEnum(PUBLICATION_STATUSES, req.query.publicationStatus, 'publicationStatus') ?? undefined;
    res.json({
      models: await vehicleModels.list({
        reviewStatus,
        publicationStatus,
        includeArchived: req.query.includeArchived === 'true',
      }),
    });
  })
);

/** Candidate suggestions. Registered before `/:id` so the literal path wins. */
crmRouter.get(
  '/vehicle-models/candidates',
  requireAdmin,
  handle(async (req, res) => {
    const make = requireText(req.query.make, 'make', 100);
    const model = requireText(req.query.model, 'model', 100);
    const modelYear = optionalYear(req.query.modelYear, 'modelYear');
    // The distinguishing fields are optional query params. They refine the OD-3
    // verdict only; the candidate query still selects on make+model+year, so a
    // caller that omits them gets exactly the previous behaviour.
    const variant = optionalText(req.query.variant, 'variant', 100);
    const trim = optionalText(req.query.trim, 'trim', 100);
    const bodyStyle = optionalText(req.query.bodyStyle, 'bodyStyle', 100);
    const powertrainType = optionalText(req.query.powertrainType, 'powertrainType', 100);
    res.json({
      candidates: await vehicleModels.candidates({ make, model, modelYear, variant, trim, bodyStyle, powertrainType }),
    });
  })
);

crmRouter.get(
  '/vehicle-models/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const model = await vehicleModels.get(id);
    if (!model) return void res.status(404).json({ error: 'Vehicle model not found' });
    res.json({ model });
  })
);

crmRouter.post(
  '/vehicle-models',
  requireAdmin,
  handle(async (req, res) => {
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [
      ...MODEL_WRITABLE_FIELDS,
      'modelYear',
      'bodyStyle',
      'powertrainType',
      'canonicalSpecsJson',
      'reviewStatus',
    ]);

    const model = await vehicleModels.create(
      {
        make: requireText(body.make, 'make', 100),
        model: requireText(body.model, 'model', 100),
        variant: optionalText(body.variant, 'variant', 100),
        trim: optionalText(body.trim, 'trim', 100),
        modelYear: optionalYear(body.modelYear),
        bodyStyle: optionalText(body.bodyStyle, 'bodyStyle', 50),
        powertrainType: optionalText(body.powertrainType, 'powertrainType', 20),
        canonicalSpecsJson: optionalText(body.canonicalSpecsJson, 'canonicalSpecsJson', 5000),
        reviewStatus: optionalEnum(MODEL_REVIEW_STATUSES, body.reviewStatus, 'reviewStatus') ?? 'DRAFT',
      },
      ACTOR
    );

    res.status(201).json({ model });
  })
);

crmRouter.put(
  '/vehicle-models/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [...MODEL_WRITABLE_FIELDS, 'modelYear', 'bodyStyle', 'powertrainType']);

    const updated = await vehicleModels.update(
      id,
      {
        make: body.make === undefined ? undefined : requireText(body.make, 'make', 100),
        model: body.model === undefined ? undefined : requireText(body.model, 'model', 100),
        variant: optionalText(body.variant, 'variant', 100),
        trim: optionalText(body.trim, 'trim', 100),
        modelYear: optionalYear(body.modelYear),
        bodyStyle: optionalText(body.bodyStyle, 'bodyStyle', 50),
        powertrainType: optionalText(body.powertrainType, 'powertrainType', 20),
      },
      ACTOR
    );
    if (!updated) return void res.status(404).json({ error: 'Vehicle model not found' });
    res.json({ model: updated });
  })
);

/**
 * Sets the model's public listing price — the number the publish gate copies into
 * `cars.price` (§S1-2). Never the dealer's `asking_price` (C4).
 */
crmRouter.post(
  '/vehicle-models/:id/listing-price',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['listingPriceRwf']);

    const price = body.listingPriceRwf === undefined ? null : nonNegativeInt(body.listingPriceRwf, 'listingPriceRwf');
    const model = await vehicleModels.setListingPrice(id, price && price > 0 ? price : null, ACTOR);
    if (!model) return void res.status(404).json({ error: 'Vehicle model not found' });
    res.json({ model });
  })
);

/**
 * The S8 publish gate: creates the model's single public `cars` row.
 *
 * Refuses with a readable reason rather than guessing: an unresolved duplicate
 * review, no listing price, an archived model, or no eligible category. Already
 * published is idempotent — it returns the existing listing id, so a retry can
 * never create a second public listing for one canonical model.
 */
crmRouter.post(
  '/vehicle-models/:id/publish',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['priceRwf', 'category']);

    const priceRwf = body.priceRwf === undefined ? undefined : nonNegativeInt(body.priceRwf, 'priceRwf');
    const category = optionalText(body.category, 'category', 50) ?? undefined;

    const result = await publishModel(id, { actor: ACTOR, priceRwf, category });
    if (!result.ok) {
      // A missing model is a 404; every other refusal is a rule, not a client
      // syntax error, so it is a 409 the UI can show verbatim.
      const status = result.error === 'Vehicle model not found' ? 404 : 409;
      return void res.status(status).json({ error: result.error });
    }
    const model = await vehicleModels.get(id);
    res.status(201).json({ carId: result.carId, model });
  })
);

/**
 * Withdraws a published model (OD-14, W-A).
 *
 * Keeps the `cars` row and never writes `cars.status` (C31). The authoritative
 * state is `publication_status = 'WITHDRAWN'`; the read path excludes it from the
 * catalog feed while `/car/:id` still resolves.
 */
crmRouter.post(
  '/vehicle-models/:id/withdraw',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    // Withdraw takes no parameters. Refusing unknown fields (rather than ignoring
    // the body) keeps the invariant the rest of this router holds: a field the
    // caller sends is either honoured or reported, never silently dropped.
    rejectUnknownFields(bodyOf(req.body), []);

    const result = await withdrawModel(id, ACTOR);
    if (!result.ok) {
      const status = result.error === 'Vehicle model not found' ? 404 : 409;
      return void res.status(status).json({ error: result.error });
    }
    const model = await vehicleModels.get(id);
    res.json({ carId: result.carId, model });
  })
);

crmRouter.post(
  '/vehicle-models/:id/duplicate',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['duplicateOfId', 'score', 'decision']);

    const model = await vehicleModels.get(id);
    if (!model) return void res.status(404).json({ error: 'Vehicle model not found' });

    // Recording a decision is separate from raising the flag, because the plan
    // permits "distinct" with nothing else set.
    if (body.decision !== undefined) {
      const decision = requireEnum(DUPLICATE_DECISIONS, body.decision, 'decision');
      const decided = await vehicleModels.decideDuplicate(id, decision, ACTOR);
      return void res.json({ model: decided });
    }

    const duplicateOfId = optionalInt(body.duplicateOfId, 'duplicateOfId');
    if (duplicateOfId === null || duplicateOfId <= 0) {
      return void res.status(400).json({ error: 'duplicateOfId is required', field: 'duplicateOfId' });
    }
    const score = requireEnum(DUPLICATE_SCORES, body.score, 'score');
    const flagged = await vehicleModels.flagDuplicate(id, duplicateOfId, score, ACTOR);
    if (!flagged) return void res.status(404).json({ error: 'Vehicle model not found' });
    res.json({ model: flagged });
  })
);

// ---------------------------------------------------------------------------
// Physical vehicles
// ---------------------------------------------------------------------------

crmRouter.get(
  '/physical-vehicles',
  requireAdmin,
  handle(async (req, res) => {
    const modelId = optionalInt(req.query.modelId, 'modelId') ?? undefined;
    const operationalStatus =
      optionalEnum(OPERATIONAL_STATUSES, req.query.operationalStatus, 'operationalStatus') ?? undefined;
    res.json({
      vehicles: await physicalVehicles.list({
        modelId: modelId ?? undefined,
        operationalStatus,
        includeArchived: req.query.includeArchived === 'true',
      }),
    });
  })
);

crmRouter.get(
  '/physical-vehicles/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const vehicle = await physicalVehicles.get(id);
    if (!vehicle) return void res.status(404).json({ error: 'Physical vehicle not found' });
    res.json({ vehicle });
  })
);

crmRouter.post(
  '/physical-vehicles',
  requireAdmin,
  handle(async (req, res) => {
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [
      ...VEHICLE_WRITABLE_FIELDS,
      'modelId',
      'mileageKm',
      'exteriorColor',
      'interiorColor',
      'operationalStatus',
      'carsId',
    ]);

    const modelId = optionalInt(body.modelId, 'modelId');
    if (modelId === null || modelId <= 0) {
      return void res.status(400).json({ error: 'modelId is required', field: 'modelId' });
    }

    const vehicle = await physicalVehicles.create(
      {
        modelId,
        vin: optionalText(body.vin, 'vin', 40),
        plate: optionalText(body.plate, 'plate', 20),
        condition: optionalText(body.condition, 'condition', 40),
        mileageKm: nonNegativeInt(body.mileageKm, 'mileageKm'),
        exteriorColor: optionalText(body.exteriorColor, 'exteriorColor', 50),
        interiorColor: optionalText(body.interiorColor, 'interiorColor', 50),
        location: optionalText(body.location, 'location', 200),
        operationalStatus: optionalEnum(OPERATIONAL_STATUSES, body.operationalStatus, 'operationalStatus') ?? 'unknown',
        carsId: optionalPositiveInt(body.carsId, 'carsId'),
      },
      ACTOR
    );

    res.status(201).json({ vehicle });
  })
);

crmRouter.put(
  '/physical-vehicles/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [...VEHICLE_WRITABLE_FIELDS, 'mileageKm', 'exteriorColor', 'interiorColor', 'operationalStatus', 'carsId']);

    const updated = await physicalVehicles.update(
      id,
      {
        vin: optionalText(body.vin, 'vin', 40),
        plate: optionalText(body.plate, 'plate', 20),
        condition: optionalText(body.condition, 'condition', 40),
        mileageKm: nonNegativeInt(body.mileageKm, 'mileageKm'),
        exteriorColor: optionalText(body.exteriorColor, 'exteriorColor', 50),
        interiorColor: optionalText(body.interiorColor, 'interiorColor', 50),
        location: optionalText(body.location, 'location', 200),
        operationalStatus: optionalEnum(OPERATIONAL_STATUSES, body.operationalStatus, 'operationalStatus') ?? undefined,
        carsId: optionalPositiveInt(body.carsId, 'carsId'),
      },
      ACTOR
    );
    if (!updated) return void res.status(404).json({ error: 'Physical vehicle not found' });
    res.json({ vehicle: updated });
  })
);

crmRouter.post(
  '/physical-vehicles/:id/duplicate',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['duplicateOfId', 'score', 'decision']);

    const vehicle = await physicalVehicles.get(id);
    if (!vehicle) return void res.status(404).json({ error: 'Physical vehicle not found' });

    if (body.decision !== undefined) {
      const decision = requireEnum(DUPLICATE_DECISIONS, body.decision, 'decision');
      const decided = await physicalVehicles.decideDuplicate(id, decision, ACTOR);
      return void res.json({ vehicle: decided });
    }

    const duplicateOfId = optionalInt(body.duplicateOfId, 'duplicateOfId');
    if (duplicateOfId === null || duplicateOfId <= 0) {
      return void res.status(400).json({ error: 'duplicateOfId is required', field: 'duplicateOfId' });
    }
    const score = requireEnum(DUPLICATE_SCORES, body.score, 'score');
    const flagged = await physicalVehicles.flagDuplicate(id, duplicateOfId, score, ACTOR);
    if (!flagged) return void res.status(404).json({ error: 'Physical vehicle not found' });
    res.json({ vehicle: flagged });
  })
);

/**
 * Existing website listings, for the "choose an existing car" picker.
 *
 * Read-only, and deliberately so: Step A links a unit to a listing that is
 * already on the site and never creates, edits, publishes or changes the status
 * of one. Prices are **omitted** — a `cars` price is the public retail price,
 * while the offer's `asking_price` is what a dealer asks; returning both on one
 * screen invites someone to treat one as the other.
 *
 * `suggested` re-orders the same rows so the likeliest match for a make/model
 * comes first. It suggests; it never links.
 */
crmRouter.get(
  '/listings',
  requireAdmin,
  handle(async (req, res) => {
    const cars = await cachedCars();
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const make = String(req.query.suggestFor ?? '').trim().toLowerCase();

    const brief = (c: Car) => ({
      id: c.id,
      name: c.name,
      year: c.year,
      status: c.status ?? null,
      featured: c.featured === true,
      image: c.image ?? null,
    });

    const filtered = q
      ? cars.filter((c) =>
          [c.name, c.brand, c.year, c.category, c.id].some((v) =>
            String(v ?? '').toLowerCase().includes(q)
          )
        )
      : cars;

    // A soft, transparent suggestion: name contains the make or model. Not a
    // match claim, and nothing is linked from it.
    const suggested = make
      ? filtered.filter((c) => String(c.name).toLowerCase().includes(make)).map(brief)
      : [];

    res.json({
      listings: filtered.map(brief),
      suggested,
      total: cars.length,
    });
  })
);

/** Computed duplicate evidence for one unit. Suggests only; merges nothing. */
crmRouter.get(
  '/physical-vehicles/:id/candidates',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const vehicle = await physicalVehicles.get(id);
    if (!vehicle) return void res.status(404).json({ error: 'Physical vehicle not found' });
    res.json({ candidates: await physicalVehicles.duplicateCandidates(id) });
  })
);

// ---------------------------------------------------------------------------
// Dealer offers
// ---------------------------------------------------------------------------

crmRouter.get(
  '/dealer-offers',
  requireAdmin,
  handle(async (req, res) => {
    const dealerId = optionalInt(req.query.dealerId, 'dealerId') ?? undefined;
    const physicalVehicleId = optionalInt(req.query.physicalVehicleId, 'physicalVehicleId') ?? undefined;
    const status = optionalEnum(OFFER_STATUSES, req.query.status, 'status') ?? undefined;
    const availability = optionalEnum(OFFER_AVAILABILITY, req.query.availability, 'availability') ?? undefined;
    res.json({
      offers: await dealerOffers.list({
        dealerId: dealerId ?? undefined,
        physicalVehicleId: physicalVehicleId ?? undefined,
        status,
        availability,
        includeArchived: req.query.includeArchived === 'true',
      }),
    });
  })
);

/** Offers whose freshness window has lapsed. Read-only; changes nothing. */
crmRouter.get(
  '/dealer-offers/stale',
  requireAdmin,
  handle(async (req, res) => {
    const offers = await dealerOffers.stale();
    res.json({ offers, fresh: offers.map((o) => dealerOffers.isFresh(o)) });
  })
);

crmRouter.get(
  '/dealer-offers/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const offer = await dealerOffers.get(id);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({ offer, photos: await offerPhotos.forOffer(id) });
  })
);

crmRouter.post(
  '/dealer-offers',
  requireAdmin,
  handle(async (req, res) => {
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [
      ...OFFER_WRITABLE_FIELDS,
      'dealerId',
      'physicalVehicleId',
      'askingPrice',
      'availability',
      'sourceUrl',
      'referenceUrl',
      'status',
    ]);

    const dealerId = optionalInt(body.dealerId, 'dealerId');
    const physicalVehicleId = optionalInt(body.physicalVehicleId, 'physicalVehicleId');
    if (dealerId === null || dealerId <= 0) {
      return void res.status(400).json({ error: 'dealerId is required', field: 'dealerId' });
    }
    if (physicalVehicleId === null || physicalVehicleId <= 0) {
      return void res.status(400).json({ error: 'physicalVehicleId is required', field: 'physicalVehicleId' });
    }

    const offer = await dealerOffers.create(
      {
        dealerId,
        physicalVehicleId,
        askingPrice: optionalMoney(body.askingPrice, 'askingPrice'),
        currency: optionalText(body.currency, 'currency', 3) ?? 'RWF',
        availability: optionalEnum(OFFER_AVAILABILITY, body.availability, 'availability') ?? 'unknown',
        sourceUrl: optionalUrl(body.sourceUrl, 'sourceUrl'),
        referenceUrl: optionalUrl(body.referenceUrl, 'referenceUrl'),
        notes: optionalText(body.notes, 'notes', 2000),
        status: optionalEnum(OFFER_STATUSES, body.status, 'status') ?? 'draft',
      },
      ACTOR
    );

    res.status(201).json({ offer });
  })
);

crmRouter.put(
  '/dealer-offers/:id',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, [...OFFER_WRITABLE_FIELDS, 'sourceUrl', 'referenceUrl']);

    const updated = await dealerOffers.update(
      id,
      {
        currency: optionalText(body.currency, 'currency', 3) ?? undefined,
        sourceUrl: optionalUrl(body.sourceUrl, 'sourceUrl'),
        referenceUrl: optionalUrl(body.referenceUrl, 'referenceUrl'),
        notes: optionalText(body.notes, 'notes', 2000),
      },
      ACTOR
    );
    if (!updated) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({ offer: updated });
  })
);

/** Price change has its own route so it is always logged with a from/to pair. */
crmRouter.post(
  '/dealer-offers/:id/price',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['askingPrice']);

    const offer = await dealerOffers.setPrice(id, optionalMoney(body.askingPrice, 'askingPrice'), ACTOR);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({ offer });
  })
);

crmRouter.post(
  '/dealer-offers/:id/availability',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['availability']);

    const availability = requireEnum(OFFER_AVAILABILITY, body.availability, 'availability');
    const offer = await dealerOffers.setAvailability(id, availability, ACTOR);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({ offer });
  })
);

crmRouter.post(
  '/dealer-offers/:id/verify',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    // Verify takes no parameters; unknown fields are refused, not dropped.
    rejectUnknownFields(bodyOf(req.body), []);
    const offer = await dealerOffers.verify(id, ACTOR);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({ offer, fresh: dealerOffers.isFresh(offer) });
  })
);

/**
 * Activates an offer.
 *
 * A second active offer for the same (dealer, vehicle) is refused by the partial
 * unique index. That error is reported as a 409 with a plain-language sentence,
 * because the plan requires the admin to see "withdraw the current offer first"
 * rather than a raw SQL error (§5.4, §8.2).
 */
crmRouter.post(
  '/dealer-offers/:id/activate',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    // Activate takes no parameters; unknown fields are refused, not dropped.
    rejectUnknownFields(bodyOf(req.body), []);

    const existing = await dealerOffers.get(id);
    if (!existing) return void res.status(404).json({ error: 'Dealer offer not found' });

    const conflict = await dealerOffers.activeFor(existing.dealerId, existing.physicalVehicleId);
    if (conflict && conflict.id !== id) {
      return void res.status(409).json({
        error:
          'This dealer already has an active offer for this vehicle. Withdraw it first, then activate this one.',
        activeOfferId: conflict.id,
      });
    }

    const offer = await dealerOffers.activate(id, ACTOR);
    res.json({ offer });
  })
);

crmRouter.post(
  '/dealer-offers/:id/withdraw',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['reason', 'supersededById']);

    const offer = await dealerOffers.withdraw(
      id,
      {
        reason: optionalText(body.reason, 'reason', 500),
        supersededById: optionalInt(body.supersededById, 'supersededById'),
      },
      ACTOR
    );
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({ offer });
  })
);

crmRouter.post(
  '/dealer-offers/:id/archive',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['reason']);

    const offer = await dealerOffers.archive(id, optionalText(body.reason, 'reason', 500), ACTOR);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({ offer });
  })
);

// ---------------------------------------------------------------------------
// Offer photos — references and decisions only, no storage
// ---------------------------------------------------------------------------

crmRouter.get(
  '/dealer-offers/:id/photos',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const offer = await dealerOffers.get(id);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });
    res.json({
      photos: await offerPhotos.forOffer(id, req.query.includeArchived === 'true'),
      representative: await offerPhotos.representativeFor(id),
    });
  })
);

/**
 * The **only** way a private offer photo's bytes become reachable (OD-4 / P1).
 *
 * Returns one short-lived signed URL per non-archived photo, minted after the
 * admin check above. Two properties make this safe to expose to the admin UI:
 *
 *  - **It never returns the stored reference as a URL, and never a public URL.**
 *    `previewUrl` is a signed URL (or `null`); `url` is the opaque stored
 *    reference, marked so the UI cannot mistake it for something fetchable.
 *  - **It degrades to "no preview", never to a public link.** With storage
 *    unconfigured, or for a reference that is not a private `offers` ref,
 *    `createSignedUrl` returns `null`, so a local or misconfigured run shows
 *    nothing rather than leaking a URL.
 *
 * `expiresIn` is echoed so the UI (and a human reading a response) can tell the
 * URL is temporary. The TTL is clamped to a short window; a request outside it
 * is refused rather than silently widened.
 */
crmRouter.get(
  '/dealer-offers/:id/photos/previews',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const offer = await dealerOffers.get(id);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });

    const requested = optionalInt(req.query.expiresIn, 'expiresIn');
    const ttl = requested ?? SIGNED_URL_DEFAULT_TTL_SECONDS;
    if (!isAllowedSignedTtl(ttl)) {
      return void res.status(400).json({
        error: `expiresIn must be a whole number of seconds between ${SIGNED_URL_MIN_TTL_SECONDS} and ${SIGNED_URL_MAX_TTL_SECONDS}`,
        field: 'expiresIn',
      });
    }

    const photos = await offerPhotos.forOffer(id);
    const previews = await Promise.all(
      photos.map(async (photo) => ({
        id: photo.id,
        // Kept opaque on purpose: it is a storage reference, not a URL.
        reference: photo.url,
        // A temporary, authorised URL — or null. Never the public form.
        previewUrl: isOwnedPrivateRef(photo.url) ? await createSignedUrl(photo.url, ttl) : null,
      }))
    );

    res.json({ photos: previews, expiresIn: ttl });
  })
);

/**
 * Attaches a photo **reference** to an offer.
 *
 * No upload and no URL is produced here. Under the approved P1 design, bytes go
 * to a private bucket and are reached through signed URLs (`createSignedUrl`,
 * used by the preview route above); the reference is stored exactly as supplied,
 * and it is a storage reference, not a fetchable URL. Uploading the bytes
 * themselves belongs to the client console step (OD-4 decision **A**).
 */
crmRouter.post(
  '/dealer-offers/:id/photos',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const offer = await dealerOffers.get(id);
    if (!offer) return void res.status(404).json({ error: 'Dealer offer not found' });

    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['reference', 'attribution', 'position']);

    const reference = requireText(body.reference, 'reference', 500);
    const photo = await offerPhotos.add(
      {
        offerId: id,
        url: reference,
        attribution: optionalText(body.attribution, 'attribution', 300),
        position: optionalInt(body.position, 'position') ?? undefined,
      },
      ACTOR
    );

    res.status(201).json({ photo });
  })
);

/** The explicit decision that a photo may be considered for public use (OD-5). */
crmRouter.post(
  '/offer-photos/:id/representative',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['isRepresentative']);

    const want = requireBool(body.isRepresentative, 'isRepresentative');
    const photo = await offerPhotos.setRepresentative(id, want, ACTOR);
    if (!photo) return void res.status(404).json({ error: 'Photo not found' });
    res.json({ photo });
  })
);

crmRouter.post(
  '/offer-photos/:id/archive',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['reason']);

    const photo = await offerPhotos.archive(id, optionalText(body.reason, 'reason', 500), ACTOR);
    if (!photo) return void res.status(404).json({ error: 'Photo not found' });
    res.json({ photo });
  })
);

/**
 * The **single deliberate destructive** photo action (T-B5, OD-4 / P1).
 *
 * Deletes the stored object while keeping the row, so the decision history
 * survives the bytes. Archiving — never this — is the default; this route exists
 * so an administrator can remove bytes on request, and it is separated from
 * `POST /archive` precisely so a routine archive cannot destroy evidence.
 *
 * Safety properties:
 *  - **It only ever removes a private `offers` object.** A reference that is not
 *    a private reference is refused with 400, so a public catalog image can never
 *    be deleted through this route.
 *  - **It records the removal** as an `offer_photo_object_removed` event, which is
 *    written even though the bytes are gone.
 *  - Deletion is best-effort: a missing object does not fail the request, because
 *    the outcome the admin wants (no bytes) is already true.
 */
crmRouter.delete(
  '/offer-photos/:id/object',
  requireAdmin,
  handle(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;

    const photo = await offerPhotos.get(id);
    if (!photo) return void res.status(404).json({ error: 'Photo not found' });

    if (!isOwnedPrivateRef(photo.url)) {
      return void res.status(400).json({
        error: 'Only a private offer photo object can be removed',
        field: 'url',
      });
    }

    const body = bodyOf(req.body);
    rejectUnknownFields(body, ['reason']);
    const reason = optionalText(body.reason, 'reason', 500);

    await removePrivateObject(photo.url);
    const updated = await offerPhotos.logObjectRemoved(id, reason, ACTOR);
    res.json({ photo: updated });
  })
);

// ---------------------------------------------------------------------------
// Activity log — read-only; the log has no write, update or delete route
// ---------------------------------------------------------------------------

crmRouter.get(
  '/activity',
  requireAdmin,
  handle(async (req, res) => {
    const subjectType = optionalEnum(ACTIVITY_SUBJECTS, req.query.subjectType, 'subjectType') ?? undefined;
    const subjectId = optionalInt(req.query.subjectId, 'subjectId') ?? undefined;
    const action = optionalEnum(ACTIVITY_ACTIONS, req.query.action, 'action') ?? undefined;

    res.json({
      events: await activity.list({
        subjectType,
        subjectId: subjectId ?? undefined,
        action,
        limit: optionalInt(req.query.limit, 'limit') ?? undefined,
      }),
      total: await activity.count(),
    });
  })
);

crmRouter.get(
  '/activity/:type/:id',
  requireAdmin,
  handle(async (req, res) => {
    const subjectType = requireEnum(ACTIVITY_SUBJECTS, req.params.type, 'subjectType');
    const subjectId = optionalInt(req.params.id, 'subjectId');
    if (subjectId === null || subjectId <= 0) {
      return void res.status(400).json({ error: 'Invalid subject id' });
    }
    res.json({ events: await activity.forSubject(subjectType, subjectId) });
  })
);

/**
 * Read-only summary used by the CRM dashboard.
 *
 * Counts come from the repositories, never from constants. "Pending duplicate
 * reviews" means a flag with no decision yet — the same condition
 * `vehicleModels.isPublicationBlocked()` applies (§6.6), so the dashboard number
 * and the publication gate can never disagree.
 *
 * Lists are used rather than a dedicated COUNT query because the tables are
 * admin-scale and this keeps the read path identical to the screens that follow.
 */
crmRouter.get(
  '/summary',
  requireAdmin,
  handle(async (_req, res) => {
    const [modelRows, vehicleRows, offerRows] = await Promise.all([
      vehicleModels.list({ includeArchived: true }),
      physicalVehicles.list({ includeArchived: true }),
      dealerOffers.list({ includeArchived: true }),
    ]);

    const [dealersTotal, activityTotal] = await Promise.all([dealers.count(), activity.count()]);

    const pendingModels = modelRows.filter(
      (m) => m.duplicateOfId !== null && m.duplicateDecision === null
    ).length;
    const pendingVehicles = vehicleRows.filter(
      (v) => v.duplicateOfId !== null && v.duplicateDecision === null
    ).length;

    res.json({
      dealers: dealersTotal,
      models: modelRows.length,
      vehicles: vehicleRows.length,
      offers: offerRows.length,
      activeOffers: offerRows.filter((o) => o.status === 'active').length,
      pendingDuplicates: pendingModels + pendingVehicles,
      pendingModelDuplicates: pendingModels,
      pendingVehicleDuplicates: pendingVehicles,
      activity: activityTotal,
    });
  })
);

/** A non-negative whole number, or null. Rejects negatives and decimals. */
function nonNegativeInt(value: unknown, field: string): number | null {
  const n = optionalInt(value, field);
  if (n !== null && n < 0) throw new ValidationError(`${field} cannot be negative`, field);
  return n;
}

/**
 * A positive whole number, or null.
 *
 * Used for `carsId`, an id pointing at an existing website listing: `0` and
 * negatives are not ids, and a decimal would identify nothing.
 */
function optionalPositiveInt(value: unknown, field: string): number | null {
  const n = optionalInt(value, field);
  if (n !== null && n <= 0) throw new ValidationError(`${field} must be a positive whole number`, field);
  return n;
}

// Re-exported so tests can assert the actor label without duplicating it.
export const CRM_ACTOR = ACTOR;
