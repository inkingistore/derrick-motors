import { describe, it, expect, beforeEach } from 'vitest';
import { sql } from '../db/connection';
import '../db/crm-schema';
import { ensureCustomerSchema } from '../db/customer-schema';
import { ensureWorkSchema } from '../db/work-schema';
ensureCustomerSchema();
ensureWorkSchema();
import { db } from '../db';
import { activity, DEFAULT_ACTOR } from '../db/activity';
import { customers } from '../db/customers';
import { ValidationError } from '../services/crm-validation';
import { normalizeName } from '../services/crm-identity';

/**
 * The Customer foundation, isolated to `:memory:`.
 *
 * The properties pinned here are the ones the owner decision and the foundation
 * brief commit to, and that would regress silently if someone "simplified" this:
 *
 *  - a Customer is the canonical profile, and CRUD works without touching leads;
 *  - one customer may have **many** leads, linked through a join table;
 *  - linking never modifies the original lead (byte-for-byte, including its JSON);
 *  - a double link is refused, not duplicated, and an unknown lead is refused;
 *  - unlinking is reversible and deletes only the join row;
 *  - a shared name is a *suggestion*, never a merge;
 *  - archiving keeps the record and its history.
 *
 * The Customer foundation writes to the shared `activity_events` log, which the
 * CRM schema owns — so both schemas are imported here, deliberately.
 */

async function reset() {
  for (const table of ['activity_events', 'followup_tasks', 'customer_assignments', 'customer_leads', 'customers', 'leads']) {
    await sql.run(`DELETE FROM ${table}`);
  }
}

beforeEach(reset);

/** Creates a lead through the real JSON-document repository, as the site does. */
async function seedLead(name = 'Alice Uwase', phone = '+250788111222', interest = 'BYD Qin Plus') {
  return db.leads.add({ name, phone, interest, at: new Date().toISOString() });
}

/** The raw stored lead rows, for a byte-for-byte "unchanged" comparison. */
async function rawLeads() {
  return sql.all<{ id: number; data: string }>('SELECT id, data FROM leads ORDER BY id');
}

describe('Customer repository CRUD', () => {
  it('creates a customer with a stable id, public id and default status', async () => {
    const customer = await customers.create({ name: 'Alice Uwase', phone: '+250788111222' });

    expect(customer.id).toBeGreaterThan(0);
    expect(customer.publicId).toMatch(/^cus_[0-9a-f]+$/);
    expect(customer.status).toBe('active');
    expect(customer.country).toBe('RW');
    expect(customer.nameKey).toBe(normalizeName('Alice Uwase'));
    expect(customer.createdAt).toBeTruthy();
    expect(customer.updatedAt).toBeTruthy();
  });

  it('stores acquisition attribution, referrer and vehicle budget', async () => {
    const customer = await customers.create({
      name: 'Aline Uwase', sourceType: 'personal_referral', sourceName: 'Family introduction',
      referrerName: 'Jean', referrerPhone: '+250788123456', vehicleInterest: 'BYD Song Plus',
      budgetMin: 25000000, budgetMax: 35000000,
    });
    expect(customer).toMatchObject({
      sourceType: 'personal_referral', sourceName: 'Family introduction',
      referrerName: 'Jean', referrerPhone: '+250788123456',
      vehicleInterest: 'BYD Song Plus', budgetMin: 25000000, budgetMax: 35000000,
    });
  });

  it('updates camel-case attribution fields without clearing omitted fields', async () => {
    const created = await customers.create({ name: 'Aline', sourceType: 'website', referrerName: 'Jean' });
    const updated = await customers.update(created.id, { sourceType: 'whatsapp' });
    expect(updated?.sourceType).toBe('whatsapp');
    expect(updated?.referrerName).toBe('Jean');
  });

  it('retrieves by id and by public id', async () => {
    const created = await customers.create({ name: 'Bob Nkurunziza', email: 'bob@example.com' });

    expect((await customers.get(created.id))?.name).toBe('Bob Nkurunziza');
    expect((await customers.findByPublicId(created.publicId))?.id).toBe(created.id);
  });

  it('returns null for an unknown id or public id', async () => {
    expect(await customers.get(999999)).toBeNull();
    expect(await customers.findByPublicId('cus_does_not_exist')).toBeNull();
  });

  it('updates permitted fields and re-normalises the name key on rename', async () => {
    const created = await customers.create({ name: 'Carol' });
    const updated = await customers.update(created.id, { name: 'Carol Mukamana', city: 'Kigali' });

    expect(updated?.name).toBe('Carol Mukamana');
    expect(updated?.city).toBe('Kigali');
    expect(updated?.nameKey).toBe(normalizeName('Carol Mukamana'));
  });

  it('does not clear a field the caller did not send', async () => {
    const created = await customers.create({ name: 'Dave', phone: '+250788999888', city: 'Huye' });
    const updated = await customers.update(created.id, { city: 'Musanze' });

    expect(updated?.phone).toBe('+250788999888');
    expect(updated?.city).toBe('Musanze');
  });

  it('changes status through its own logged transition', async () => {
    const created = await customers.create({ name: 'Eve' });
    const changed = await customers.setStatus(created.id, 'prospect');

    expect(changed?.status).toBe('prospect');
    const events = await activity.forSubject('customer', created.id);
    const transition = events.find((e) => e.action === 'customer_status_changed');
    expect(transition).toMatchObject({ fromState: 'active', toState: 'prospect', actor: DEFAULT_ACTOR });
  });

  it('lists and searches customers by name, phone or email', async () => {
    await customers.create({ name: 'Fabrice Habimana', phone: '+250788000111' });
    await customers.create({ name: 'Grace Iradukunda', email: 'grace@example.com' });

    expect((await customers.list()).length).toBe(2);
    expect((await customers.list({ search: 'fabrice' })).map((c) => c.name)).toEqual(['Fabrice Habimana']);
    expect((await customers.list({ search: '788000111' })).map((c) => c.name)).toEqual(['Fabrice Habimana']);
    expect((await customers.list({ search: 'grace@example' })).map((c) => c.name)).toEqual(['Grace Iradukunda']);
  });

  it('can restrict customer lists to the currently assigned employee', async () => {
    const assigned = await customers.create({ name: 'Assigned customer' });
    const other = await customers.create({ name: 'Other customer' });
    await sql.run('INSERT INTO customer_assignments (customer_id, employee_id, assigned_by) VALUES (?,?,?)', [assigned.id, 7, 'admin']);
    await sql.run('INSERT INTO customer_assignments (customer_id, employee_id, assigned_by, ended_at) VALUES (?,?,?,?)', [other.id, 7, 'admin', '2026-01-01 00:00:00']);
    expect((await customers.list({ assignedEmployeeId: 7 })).map((c) => c.id)).toEqual([assigned.id]);
  });

  it('counts active customers only, unless archived are requested', async () => {
    const a = await customers.create({ name: 'Henry' });
    await customers.create({ name: 'Irene' });
    await customers.archive(a.id);

    expect(await customers.count()).toBe(1);
    expect(await customers.count({ includeArchived: true })).toBe(2);
  });

  it('archives without deleting, keeping the record and its history', async () => {
    const created = await customers.create({ name: 'Jack' });
    const archived = await customers.archive(created.id, 'duplicate of a real client');

    expect(archived?.status).toBe('archived');
    expect(archived?.archivedAt).toBeTruthy();
    expect(await customers.get(created.id)).not.toBeNull();
    expect((await customers.list()).map((c) => c.id)).not.toContain(created.id);
    expect((await customers.list({ includeArchived: true })).map((c) => c.id)).toContain(created.id);

    const events = await activity.forSubject('customer', created.id);
    expect(events.some((e) => e.action === 'customer_archived')).toBe(true);
  });

  it('leaves every customer action in the shared append-only log', async () => {
    const created = await customers.create({ name: 'Kevin' });
    await customers.update(created.id, { city: 'Rubavu' });

    const actions = (await activity.forSubject('customer', created.id)).map((e) => e.action);
    expect(actions).toContain('customer_created');
    expect(actions).toContain('customer_updated');

    const api = activity as unknown as Record<string, unknown>;
    expect(api.update).toBeUndefined();
    expect(api.remove).toBeUndefined();
  });
});

describe('duplicate suggestion never merges', () => {
  it('suggests a same-name customer but still creates a second one', async () => {
    const first = await customers.create({ name: 'Alice Uwase' });
    const candidate = await customers.candidates('alice  uwase');

    expect(candidate.map((c) => c.id)).toEqual([first.id]);

    const second = await customers.create({ name: 'Alice Uwase' });
    expect(second.id).not.toBe(first.id);
    expect((await customers.list()).length).toBe(2);
  });

  it('excludes the record being edited from its own candidate list', async () => {
    const created = await customers.create({ name: 'Moses' });
    expect(await customers.candidates('Moses', { excludeId: created.id })).toEqual([]);
  });

  it('returns no candidates for a blank name', async () => {
    await customers.create({ name: 'Nobody' });
    expect(await customers.candidates('   ')).toEqual([]);
  });

  it('surfaces an exact-phone match even when the name differs', async () => {
    const first = await customers.create({ name: 'Alice Uwase', phone: '+250788111222' });

    const byPhone = await customers.candidates('A. Uwase', { phone: '+250788111222' });
    expect(byPhone.map((c) => c.id)).toEqual([first.id]);

    // A different phone and a different name is not a suggestion.
    expect(await customers.candidates('A. Uwase', { phone: '+250788000000' })).toEqual([]);
  });

  it('does not treat a similar-but-different phone as a match', async () => {
    await customers.create({ name: 'Alice Uwase', phone: '+250788111222' });
    // Different name AND a near-miss phone: neither criterion matches.
    expect(await customers.candidates('Someone Else', { phone: '+250788111223' })).toEqual([]);
  });
});

describe('Lead linking', () => {
  it('links one existing lead to a customer without touching the lead', async () => {
    const lead = await seedLead();
    const customer = await customers.create({ name: 'Alice Uwase' });
    const before = await rawLeads();

    const link = await customers.linkLead(customer.id, lead.id);

    expect(link.customerId).toBe(customer.id);
    expect(link.leadId).toBe(lead.id);
    expect(link.linkedBy).toBe(DEFAULT_ACTOR);
    expect(await rawLeads()).toEqual(before);
  });

  it('links multiple leads to one customer', async () => {
    const a = await seedLead('Alice Uwase', '+250788111222', 'BYD Qin Plus');
    const b = await seedLead('Alice Uwase', '+250788111222', 'Toyota RAV4');
    const c = await seedLead('Alice Uwase', '+250788111222', 'Nissan Leaf');
    const customer = await customers.create({ name: 'Alice Uwase' });
    const before = await rawLeads();

    await customers.linkLead(customer.id, a.id);
    await customers.linkLead(customer.id, b.id);
    await customers.linkLead(customer.id, c.id);

    const links = await customers.links(customer.id);
    expect(links.map((l) => l.leadId).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(await rawLeads()).toEqual(before);
  });

  it('returns the original lead records, unchanged, for a customer', async () => {
    const lead = await seedLead('Alice Uwase', '+250788111222', 'BYD Qin Plus');
    const customer = await customers.create({ name: 'Alice Uwase' });
    await customers.linkLead(customer.id, lead.id);

    const linked = await customers.linkedLeads(customer.id);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      id: lead.id,
      name: 'Alice Uwase',
      phone: '+250788111222',
      interest: 'BYD Qin Plus',
      at: lead.at,
    });
  });

  it('refuses a double link instead of duplicating it', async () => {
    const lead = await seedLead();
    const customer = await customers.create({ name: 'Alice Uwase' });
    await customers.linkLead(customer.id, lead.id);

    await expect(customers.linkLead(customer.id, lead.id)).rejects.toBeInstanceOf(ValidationError);
    expect(await customers.links(customer.id)).toHaveLength(1);
  });

  it('refuses to link a lead that does not exist', async () => {
    const customer = await customers.create({ name: 'Alice Uwase' });

    await expect(customers.linkLead(customer.id, 999999)).rejects.toBeInstanceOf(ValidationError);
    expect(await customers.links(customer.id)).toEqual([]);
  });

  it('refuses to link to a customer that does not exist', async () => {
    const lead = await seedLead();

    await expect(customers.linkLead(999999, lead.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it('unlinks reversibly: only the join row goes, the lead survives', async () => {
    const lead = await seedLead();
    const customer = await customers.create({ name: 'Alice Uwase' });
    const before = await rawLeads();
    await customers.linkLead(customer.id, lead.id);

    expect(await customers.unlinkLead(customer.id, lead.id)).toBe(true);
    expect(await customers.links(customer.id)).toEqual([]);
    expect(await rawLeads()).toEqual(before);

    // And the pair can be linked again, which a delete of the lead would prevent.
    await customers.linkLead(customer.id, lead.id);
    expect(await customers.links(customer.id)).toHaveLength(1);
  });

  it('reports false when unlinking a pair that was never linked', async () => {
    const customer = await customers.create({ name: 'Alice Uwase' });
    expect(await customers.unlinkLead(customer.id, 1)).toBe(false);
  });

  it('finds the customer a lead belongs to', async () => {
    const lead = await seedLead();
    const customer = await customers.create({ name: 'Alice Uwase' });
    await customers.linkLead(customer.id, lead.id);

    expect((await customers.forLead(lead.id)).map((c) => c.id)).toEqual([customer.id]);
    expect(await customers.forLead(999999)).toEqual([]);
  });

  it('lets two different customers reference the same lead', async () => {
    const lead = await seedLead();
    const a = await customers.create({ name: 'Alice Uwase' });
    const b = await customers.create({ name: 'A. Uwase' });

    await customers.linkLead(a.id, lead.id);
    await customers.linkLead(b.id, lead.id);

    expect(await customers.links(a.id)).toHaveLength(1);
    expect(await customers.links(b.id)).toHaveLength(1);
  });
});

describe('existing Lead behaviour is preserved', () => {
  it('the public submission path still stores and reads leads unchanged', async () => {
    const created = await db.leads.add({
      name: 'Public Visitor',
      phone: '+250788555444',
      interest: 'General interest',
      at: '2026-01-02T03:04:05.000Z',
    });

    const all = await db.leads.all();
    expect(all).toHaveLength(1);
    expect(all[0]).toEqual(created);

    const raw = await rawLeads();
    expect(JSON.parse(raw[0].data)).toMatchObject({
      name: 'Public Visitor',
      phone: '+250788555444',
      interest: 'General interest',
      at: '2026-01-02T03:04:05.000Z',
    });
  });

  it('creating and linking customers leaves an unrelated lead byte-identical', async () => {
    const untouched = await seedLead('Unrelated Lead', '+250788000000', 'Nothing');
    const before = await rawLeads();

    const customer = await customers.create({ name: 'Some Customer' });
    await customers.update(customer.id, { city: 'Kigali' });
    await customers.archive(customer.id);

    expect(await rawLeads()).toEqual(before);
    expect((await db.leads.all()).map((l) => l.id)).toEqual([untouched.id]);
  });
});
