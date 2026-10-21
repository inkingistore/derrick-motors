import { describe, it, expect, beforeEach } from 'vitest';
import { sql } from '../db/connection';
import '../db/crm-schema';
import { activity, DEFAULT_ACTOR } from '../db/activity';
import { dealers } from '../db/dealers';
import { vehicleModels } from '../db/vehicle-models';
import { physicalVehicles } from '../db/physical-vehicles';
import { dealerOffers, DEFAULT_STALE_AFTER_DAYS } from '../db/dealer-offers';
import { offerPhotos } from '../db/offer-photos';
import { dedupeKeyOf, normalizeName } from '../services/crm-identity';

/**
 * The CRM repositories (S3) and the activity log (S5), isolated to `:memory:`.
 *
 * The properties pinned here are the ones the plan commits to and that would
 * regress silently if someone "simplified" the code:
 *
 *  - identity is a candidate, never a merge — two models can share a key;
 *  - two units of one model stay two records;
 *  - an offer's price/availability belong to it and never touch another's;
 *  - one active offer per (dealer, unit), with withdraw-then-reoffer preserving
 *    history;
 *  - a photo is internal until an admin explicitly promotes it, and stores a
 *    reference rather than any public URL;
 *  - the activity log is append-only and records before/after.
 */

async function reset() {
  for (const table of [
    'activity_events',
    'offer_photos',
    'dealer_offers',
    'physical_vehicles',
    'vehicle_models',
    'dealers',
  ]) {
    await sql.run(`DELETE FROM ${table}`);
  }
}

beforeEach(reset);

/** Builds a dealer → model → unit → offer chain, returning its ids. */
async function seedChain(overrides: { make?: string; model?: string; year?: number | null } = {}) {
  const dealer = await dealers.create({ name: 'Kigali EV Traders', phone: '+250788000000' });
  const model = await vehicleModels.create({
    make: overrides.make ?? 'BYD',
    model: overrides.model ?? 'Qin Plus',
    modelYear: overrides.year === undefined ? 2023 : overrides.year,
    variant: 'EV',
    trim: 'Luxury',
  });
  const unit = await physicalVehicles.create({ modelId: model.id, mileageKm: 14500, condition: 'used' });
  const offer = await dealerOffers.create({
    dealerId: dealer.id,
    physicalVehicleId: unit.id,
    askingPrice: 21000000,
    availability: 'unconfirmed',
  });
  return { dealer, model, unit, offer };
}

describe('activity log is append-only and records transitions', () => {
  it('appends an event for a created dealer with its actor and state', async () => {
    const dealer = await dealers.create({ name: 'Acme Motors' });
    const events = await activity.forSubject('dealer', dealer.id);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      subjectType: 'dealer',
      subjectId: dealer.id,
      action: 'dealer_created',
      actor: DEFAULT_ACTOR,
      toState: 'prospect',
    });
  });

  it('records before and after for a price change', async () => {
    const { offer } = await seedChain();
    await dealerOffers.setPrice(offer.id, 19500000);

    const events = await activity.forSubject('dealer_offer', offer.id);
    const priceEvent = events.find((e) => e.action === 'offer_price_changed');

    expect(priceEvent).toBeDefined();
    expect(await activity.detailOf(priceEvent!.id)).toEqual({
      from: 21000000,
      to: 19500000,
      currency: 'RWF',
    });
  });

  it('offers no update or delete method — history cannot be rewritten', () => {
    const api = activity as unknown as Record<string, unknown>;
    expect(api.update).toBeUndefined();
    expect(api.remove).toBeUndefined();
    expect(api.delete).toBeUndefined();
  });

  it('filters the log by subject and action', async () => {
    const { offer } = await seedChain();
    await dealerOffers.setAvailability(offer.id, 'confirmed');
    await dealerOffers.verify(offer.id);

    const availability = await activity.list({ action: 'offer_availability_changed' });
    expect(availability).toHaveLength(1);
    expect(availability[0].toState).toBe('confirmed');

    const verified = await activity.list({ action: 'offer_verified' });
    expect(verified).toHaveLength(1);
  });

  it('appends a second event rather than replacing the first', async () => {
    const { offer } = await seedChain();
    await dealerOffers.setPrice(offer.id, 20000000);
    await dealerOffers.setPrice(offer.id, 19000000);

    const events = (await activity.forSubject('dealer_offer', offer.id)).filter(
      (e) => e.action === 'offer_price_changed'
    );
    expect(events).toHaveLength(2);
  });
});

describe('model identity is a candidate to review, never a key', () => {
  it('allows two models that share a dedupe key', async () => {
    const a = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus', modelYear: 2023 });
    const b = await vehicleModels.create({ make: 'byd', model: 'qin  plus', modelYear: 2023 });

    expect(a.dedupeKey).toBe(b.dedupeKey);
    expect(b.id).not.toBe(a.id);
    expect(await vehicleModels.list({ dedupeKey: a.dedupeKey })).toHaveLength(2);
  });

  it('suggests near matches without creating anything', async () => {
    const created = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus', modelYear: 2023 });
    const before = await vehicleModels.list();

    const candidates = await vehicleModels.candidates({ make: 'BYD', model: 'Qin Plus', modelYear: 2023 });

    expect(candidates.map((c) => c.model.id)).toContain(created.id);
    expect(candidates[0].exact).toBe(true);
    expect(await vehicleModels.list()).toHaveLength(before.length);
  });

  it('surfaces a different-year neighbour as a non-exact candidate', async () => {
    await vehicleModels.create({ make: 'BYD', model: 'Qin Plus', modelYear: 2022 });
    const candidates = await vehicleModels.candidates({ make: 'BYD', model: 'Qin Plus', modelYear: 2023 });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].exact).toBe(false);
    expect(candidates[0].reason).toMatch(/different year/);
  });

  it('links a flagged duplicate but never merges the rows', async () => {
    const a = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    const b = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus Plus' });

    await vehicleModels.flagDuplicate(b.id, a.id, 'probable');

    const flagged = await vehicleModels.get(b.id);
    expect(flagged!.duplicateOfId).toBe(a.id);
    expect(flagged!.duplicateScore).toBe('probable');
    // Both records still exist and neither was folded into the other.
    expect(await vehicleModels.get(a.id)).not.toBeNull();
    expect(await vehicleModels.list()).toHaveLength(2);
  });

  it('blocks publication only while a flag is undecided', async () => {
    const a = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    const b = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus Plus' });
    await vehicleModels.flagDuplicate(b.id, a.id, 'probable');

    expect(vehicleModels.isPublicationBlocked((await vehicleModels.get(b.id))!)).toBe(true);

    await vehicleModels.decideDuplicate(b.id, 'distinct');
    const decided = await vehicleModels.get(b.id);
    expect(vehicleModels.isPublicationBlocked(decided!)).toBe(false);
    expect(decided!.duplicateOfId).toBeNull();
  });

  it('refuses to flag a model as a duplicate of itself', async () => {
    const a = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    await expect(vehicleModels.flagDuplicate(a.id, a.id, 'definite')).rejects.toThrow();
  });

  it('recomputes the advisory keys when identity text changes', async () => {
    const model = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus', modelYear: 2023 });
    await vehicleModels.update(model.id, { model: 'Qin Plus Plus' });

    const updated = await vehicleModels.get(model.id);
    expect(updated!.modelKey).toBe(normalizeName('Qin Plus Plus'));
    expect(updated!.dedupeKey).toBe(dedupeKeyOf({ make: 'BYD', model: 'Qin Plus Plus', modelYear: 2023 }));
  });

  it('keeps variant and trim through an unrelated edit', async () => {
    const { model } = await seedChain();
    await vehicleModels.update(model.id, { bodyStyle: 'SUV' });

    const updated = await vehicleModels.get(model.id);
    expect(updated!.variant).toBe('EV');
    expect(updated!.trim).toBe('Luxury');
  });
});

describe('physical vehicles stay distinct and never touch cars.status', () => {
  it('keeps two units of one model as two rows with distinct references', async () => {
    const model = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    const first = await physicalVehicles.create({ modelId: model.id, vin: 'VIN-A' });
    const second = await physicalVehicles.create({ modelId: model.id, vin: 'VIN-B' });

    expect(first.internalRef).not.toBe(second.internalRef);
    expect(await physicalVehicles.forModel(model.id)).toHaveLength(2);
  });

  it('allocates the serial in the documented DM-<year>-<n> shape', async () => {
    const model = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    const unit = await physicalVehicles.create({ modelId: model.id });
    expect(unit.internalRef).toMatch(/^DM-\d{4}-\d{6}$/);
  });

  it('scores a duplicate candidate without merging anything', async () => {
    const model = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    const a = await physicalVehicles.create({ modelId: model.id, vin: 'SAME-VIN' });
    const b = await physicalVehicles.create({ modelId: model.id, vin: 'SAME-VIN' });

    const candidates = await physicalVehicles.duplicateCandidates(b.id);
    expect(candidates.map((c) => c.vehicle.id)).toContain(a.id);
    expect(candidates[0].score).toBe('definite');
    expect(await physicalVehicles.forModel(model.id)).toHaveLength(2);
  });

  it('treats a shared plate on the same model as probable', async () => {
    const model = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    await physicalVehicles.create({ modelId: model.id, plate: 'RAD 123 A' });
    const b = await physicalVehicles.create({ modelId: model.id, plate: 'RAD 123 A' });

    const candidates = await physicalVehicles.duplicateCandidates(b.id);
    expect(candidates[0].score).toBe('probable');
  });

  it('archives a unit without deleting its offers', async () => {
    const { unit, offer } = await seedChain();
    await physicalVehicles.archive(unit.id, 'sold elsewhere');

    expect((await physicalVehicles.get(unit.id))!.archivedAt).not.toBeNull();
    expect(await dealerOffers.get(offer.id)).not.toBeNull();
  });
});

describe('offers keep their own truth', () => {
  it('does not let one offer overwrite another', async () => {
    const model = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    const dealerA = await dealers.create({ name: 'Dealer A' });
    const dealerB = await dealers.create({ name: 'Dealer B' });
    const unit = await physicalVehicles.create({ modelId: model.id });

    const offerA = await dealerOffers.create({
      dealerId: dealerA.id,
      physicalVehicleId: unit.id,
      askingPrice: 21000000,
    });
    const offerB = await dealerOffers.create({
      dealerId: dealerB.id,
      physicalVehicleId: unit.id,
      askingPrice: 19500000,
    });

    await dealerOffers.setPrice(offerA.id, 20000000);

    expect((await dealerOffers.get(offerA.id))!.askingPrice).toBe(20000000);
    expect((await dealerOffers.get(offerB.id))!.askingPrice).toBe(19500000);
  });

  it('is a no-op when a price change would not change anything', async () => {
    const { offer } = await seedChain();
    const before = await activity.forSubject('dealer_offer', offer.id);

    await dealerOffers.setPrice(offer.id, offer.askingPrice);

    expect(await activity.forSubject('dealer_offer', offer.id)).toHaveLength(before.length);
  });

  it('never writes the asking price into cars.price', async () => {
    const { offer } = await seedChain();
    // `cars` stores a JSON document, so the check reads the parsed rows rather
    // than a column: no car may carry a dealer's asking price.
    const rows = await sql.all<{ data: string }>('SELECT data FROM cars');
    const prices = rows
      .map((r) => {
        try {
          return (JSON.parse(r.data) as { price?: unknown }).price;
        } catch {
          return undefined;
        }
      })
      .filter((p) => p !== undefined);
    expect(prices).not.toContain(offer.askingPrice);
    expect(prices).not.toContain(21000000);
  });

  it('derives freshness rather than storing it', async () => {
    const { offer } = await seedChain();
    // An active, verified, confirmed offer is fresh; the same offer unverified
    // is not. Nothing about freshness is stored in a column.
    expect(dealerOffers.isFresh(offer)).toBe(false);

    await dealerOffers.activate(offer.id);
    await dealerOffers.setAvailability(offer.id, 'confirmed');
    await dealerOffers.verify(offer.id);
    const fresh = await dealerOffers.get(offer.id);
    expect(dealerOffers.isFresh(fresh!)).toBe(true);

    const cols = await sql.columns('dealer_offers');
    expect(cols).not.toContain('is_fresh');
    expect(cols).not.toContain('fresh');
  });

  it('treats an offer with no verification as stale', async () => {
    const { offer } = await seedChain();
    await dealerOffers.activate(offer.id);

    const stale = await dealerOffers.stale();
    expect(stale.map((o) => o.id)).toContain(offer.id);
  });

  it('exposes the staleness window as a named constant (OD-6)', () => {
    expect(DEFAULT_STALE_AFTER_DAYS).toBe(30);
  });
});

describe('one active offer per (dealer, vehicle), history preserved', () => {
  it('refuses a second active offer for the same pair', async () => {
    const { dealer, unit, offer } = await seedChain();
    await dealerOffers.activate(offer.id);

    await expect(
      dealerOffers.create({
        dealerId: dealer.id,
        physicalVehicleId: unit.id,
        askingPrice: 22000000,
        status: 'active',
      })
    ).rejects.toThrow();
  });

  it('frees the active slot once the first offer is withdrawn', async () => {
    const { dealer, unit, offer } = await seedChain();
    await dealerOffers.activate(offer.id);
    await dealerOffers.withdraw(offer.id, { reason: 'dealer pulled out' });

    const replacement = await dealerOffers.create({
      dealerId: dealer.id,
      physicalVehicleId: unit.id,
      askingPrice: 22000000,
      status: 'active',
    });

    expect(replacement.status).toBe('active');
    const withdrawn = await dealerOffers.get(offer.id);
    expect(withdrawn!.status).toBe('withdrawn');
    // The old row is still readable: history, not deletion.
    expect(await dealerOffers.forVehicle(unit.id)).toHaveLength(2);
  });

  it('lets two dealers hold active offers on the same unit', async () => {
    const model = await vehicleModels.create({ make: 'BYD', model: 'Qin Plus' });
    const unit = await physicalVehicles.create({ modelId: model.id });
    const dealerA = await dealers.create({ name: 'Dealer A' });
    const dealerB = await dealers.create({ name: 'Dealer B' });

    const a = await dealerOffers.create({ dealerId: dealerA.id, physicalVehicleId: unit.id, status: 'active' });
    const b = await dealerOffers.create({ dealerId: dealerB.id, physicalVehicleId: unit.id, status: 'active' });

    expect(a.status).toBe('active');
    expect(b.status).toBe('active');
    expect(await dealerOffers.activeFor(dealerA.id, unit.id)).toMatchObject({ id: a.id });
  });

  it('records a reason when an offer is withdrawn', async () => {
    const { offer } = await seedChain();
    await dealerOffers.withdraw(offer.id, { reason: 'no longer available' });

    const event = (await activity.forSubject('dealer_offer', offer.id)).find((e) => e.action === 'offer_withdrawn');
    expect(event).toBeDefined();
    expect(await activity.detailOf(event!.id)).toMatchObject({ reason: 'no longer available' });
  });

  it('archives rather than deletes an offer', async () => {
    const { offer } = await seedChain();
    await dealerOffers.archive(offer.id, 'duplicate record');

    const archived = await dealerOffers.get(offer.id);
    expect(archived!.status).toBe('archived');
    expect(archived!.archivedAt).not.toBeNull();
  });
});

describe('offer photos are private until explicitly chosen', () => {
  it('adds a photo as internal, never representative by default', async () => {
    const { offer } = await seedChain();
    const photo = await offerPhotos.add({ offerId: offer.id, url: 'offers/private/abc.jpg' });

    expect(photo.isRepresentative).toBe(false);
    expect(await offerPhotos.representativeFor(offer.id)).toHaveLength(0);
  });

  it('returns the stored reference unchanged and builds no URL', async () => {
    const { offer } = await seedChain();
    const reference = 'offers/2026/private/abc.jpg';
    const photo = await offerPhotos.add({ offerId: offer.id, url: reference });

    expect(photo.url).toBe(reference);
    expect(photo.url).not.toMatch(/^https?:\/\//);
    expect(photo.url).not.toContain('/object/public/');
  });

  it('publishes only after an explicit, reversible admin decision', async () => {
    const { offer } = await seedChain();
    const photo = await offerPhotos.add({ offerId: offer.id, url: 'offers/private/abc.jpg' });

    await offerPhotos.setRepresentative(photo.id, true);
    expect(await offerPhotos.representativeFor(offer.id)).toHaveLength(1);

    await offerPhotos.setRepresentative(photo.id, false);
    expect(await offerPhotos.representativeFor(offer.id)).toHaveLength(0);
  });

  it('assigns ascending positions so display order is stable', async () => {
    const { offer } = await seedChain();
    const first = await offerPhotos.add({ offerId: offer.id, url: 'offers/a.jpg' });
    const second = await offerPhotos.add({ offerId: offer.id, url: 'offers/b.jpg' });

    expect(first.position).toBe(0);
    expect(second.position).toBe(1);
    expect((await offerPhotos.forOffer(offer.id)).map((p) => p.url)).toEqual(['offers/a.jpg', 'offers/b.jpg']);
  });

  it('clears the representative flag when a photo is archived', async () => {
    const { offer } = await seedChain();
    const photo = await offerPhotos.add({ offerId: offer.id, url: 'offers/a.jpg' });
    await offerPhotos.setRepresentative(photo.id, true);
    await offerPhotos.archive(photo.id, 'dealer withdrew consent');

    const archived = await offerPhotos.get(photo.id);
    expect(archived!.archivedAt).not.toBeNull();
    expect(archived!.isRepresentative).toBe(false);
    expect(await offerPhotos.representativeFor(offer.id)).toHaveLength(0);
  });
});

describe('dealers warn about a duplicate name without ever blocking', () => {
  const list = (rows: Array<{ name: string }>) => rows.map((d) => d.name);

  it('suggests a dealer whose name differs only in case or spacing', async () => {
    await dealers.create({ name: 'Kigali EV Traders' });
    const found = await dealers.candidates('  kigali   ev traders ');
    expect(list(found)).toEqual(['Kigali EV Traders']);
  });

  it('suggests nothing for a genuinely new name', async () => {
    await dealers.create({ name: 'Kigali EV Traders' });
    expect(await dealers.candidates('Musanze Auto')).toEqual([]);
  });

  it('never blocks the second create — both rows survive', async () => {
    const first = await dealers.create({ name: 'Acme Motors' });
    const second = await dealers.create({ name: 'Acme Motors' });
    expect(second.id).not.toBe(first.id);
    expect(list(await dealers.candidates('Acme Motors'))).toHaveLength(2);
  });

  it('can exclude the record being edited from its own warning', async () => {
    const dealer = await dealers.create({ name: 'Acme Motors' });
    const found = await dealers.candidates('Acme Motors', { excludeId: dealer.id });
    expect(found).toEqual([]);
  });

  it('returns nothing for a blank name rather than every dealer', async () => {
    await dealers.create({ name: 'Acme Motors' });
    expect(await dealers.candidates('   ')).toEqual([]);
  });

  it('includes archived dealers, since re-adding one is the case it guards', async () => {
    const dealer = await dealers.create({ name: 'Acme Motors' });
    await dealers.archive(dealer.id, 'closed');
    expect(list(await dealers.candidates('Acme Motors'))).toEqual(['Acme Motors']);
  });
});

describe('dealer records are internal and archived, not deleted', () => {
  it('stores no login credential and no password field', async () => {
    const cols = await sql.columns('dealers');
    expect(cols).not.toContain('password');
    expect(cols).not.toContain('password_hash');
    expect(cols).not.toContain('session');
  });

  it('archives a dealer, preserving their offers', async () => {
    const { dealer, offer } = await seedChain();
    await dealers.archive(dealer.id, 'no longer trading');

    const archived = await dealers.get(dealer.id);
    expect(archived!.status).toBe('inactive');
    expect(archived!.archivedAt).not.toBeNull();
    expect(await dealerOffers.get(offer.id)).not.toBeNull();
    // Archived dealers leave the default list.
    expect((await dealers.list()).map((d) => d.id)).not.toContain(dealer.id);
  });

  it('logs a status change with its from and to', async () => {
    const dealer = await dealers.create({ name: 'Acme' });
    await dealers.setStatus(dealer.id, 'active');

    const events = await activity.list({ action: 'dealer_status_changed' });
    expect(events[0]).toMatchObject({ fromState: 'prospect', toState: 'active' });
  });

  it('does not log a status change that changes nothing', async () => {
    const dealer = await dealers.create({ name: 'Acme' });
    const before = await activity.forSubject('dealer', dealer.id);
    await dealers.setStatus(dealer.id, 'prospect');
    expect(await activity.forSubject('dealer', dealer.id)).toHaveLength(before.length);
  });
});
