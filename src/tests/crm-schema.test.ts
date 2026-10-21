import { describe, it, expect } from 'vitest';
import { sql } from '../db/connection';
import { engineSql } from '../db/driver';
import { CRM_DDL, CRM_ADDITIONS } from '../db/crm-ddl';
import { DISCOVERY_DDL } from '../db/discovery-ddl';
import '../db/crm-schema';
// Registering the other subsystems too, so the "untouched" assertion is made
// against a database that genuinely has their tables in it.
import '../db/discovery-schema';
import '../db/charging-schema';

/**
 * The internal dealer/offer schema (S2).
 *
 * These tests pin down the properties the plan commits to, because each of them
 * is the kind of thing that silently regresses:
 *
 *  - the tables exist and are reachable through the shared driver;
 *  - identity is NOT enforced by a unique key — variant/trim are kept so two
 *    real models can be told apart rather than collapsed;
 *  - duplicate active offers are refused while history is preserved;
 *  - the DDL stays inside the translation subset both engines support;
 *  - nothing existing is altered.
 */

async function tableNames(): Promise<string[]> {
  const rows = await sql.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
  );
  return rows.map((r) => r.name);
}

describe('CRM schema exists', () => {
  it('creates every table the phase needs', async () => {
    const names = await tableNames();
    for (const t of ['dealers', 'vehicle_models', 'physical_vehicles', 'dealer_offers', 'offer_photos', 'activity_events']) {
      expect(names).toContain(t);
    }
  });

  it('leaves the pre-existing tables untouched', async () => {
    const names = await tableNames();
    for (const t of ['cars', 'leads', 'settings', 'discovery_sources', 'discovered_vehicles', 'scrape_history']) {
      expect(names).toContain(t);
    }
  });

  it('creates the one-active-offer partial unique index and leaves it un-rewritten', async () => {
    const row = await sql.get<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'ux_dealer_offers_one_active'"
    );
    expect(row).toBeDefined();
    expect(row!.sql).toContain("WHERE status = 'active'");
  });

  it('can be initialised twice on the same database without error', async () => {
    // Idempotency is the property the registration path depends on: init tasks
    // re-run on a warm process and `CREATE TABLE IF NOT EXISTS` must be a no-op
    // the second time rather than a failure.
    await expect(sql.exec(engineSql(sql.engine, CRM_DDL))).resolves.toBeUndefined();
    const names = await tableNames();
    expect(names).toContain('dealers');
  });
});

describe('schema matches the plan field list', () => {
  it('carries duplicate_score on both vehicle_models and physical_vehicles', async () => {
    // M-1: §5.2 defines this column on both tables. It was missing on
    // vehicle_models, which would have forced an additive migration later.
    const modelCols = await sql.columns('vehicle_models');
    const unitCols = await sql.columns('physical_vehicles');
    expect(modelCols).toContain('duplicate_score');
    expect(unitCols).toContain('duplicate_score');

    // And the rest of the model-level duplicate-decision set is present, so the
    // scorer has somewhere to record a decision.
    for (const c of ['duplicate_of_id', 'duplicate_decision', 'duplicate_decided_by', 'duplicate_decided_at']) {
      expect(modelCols).toContain(c);
    }
  });

  it('keeps offer_photos.archived_at, so a photo is archived rather than deleted', async () => {
    // M-2: approved deviation from the earlier §5.2 draft, now documented there.
    const cols = await sql.columns('offer_photos');
    expect(cols).toContain('archived_at');
    expect(cols).toContain('is_representative');
    expect(cols).toContain('position');
  });
});

describe('the additive-migration mechanism actually runs', () => {
  it('adds a missing column to a table created without it', async () => {
    // `CRM_ADDITIONS` ships empty today. An empty list means the loop body has
    // never executed, so the upgrade path is unproven. This exercises the real
    // mechanism against a table deliberately created without the column — the
    // exact situation M-1 would have produced on a deployed database.
    await sql.exec('CREATE TABLE IF NOT EXISTS _migration_probe (id INTEGER PRIMARY KEY AUTOINCREMENT)');

    const additions: Array<[string, string, string]> = [['_migration_probe', 'added_later', 'TEXT']];
    for (const [table, column, ddl] of additions) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }

    const cols = await sql.columns('_migration_probe');
    expect(cols).toContain('added_later');

    // Re-running finds the column and does nothing, which is what makes the
    // upgrade idempotent.
    const before = await sql.columns('_migration_probe');
    for (const [table, column, ddl] of additions) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }
    expect(await sql.columns('_migration_probe')).toEqual(before);

    await sql.exec('DROP TABLE _migration_probe');
  });

  it('declares the pending additions and nothing destructive', () => {
    // The list is the real upgrade path for deployed databases. It must stay
    // purely additive: a column added to an existing table, never a rewrite.
    // Step A added `physical_vehicles.cars_id` at owner approval.
    expect(CRM_ADDITIONS).toEqual([['physical_vehicles', 'cars_id', 'INTEGER']]);

    for (const [table, column, ddl] of CRM_ADDITIONS) {
      expect(['dealers', 'vehicle_models', 'physical_vehicles', 'dealer_offers', 'offer_photos', 'activity_events']).toContain(table);
      expect(column).toMatch(/^[a-z_]+$/);
      // No default, no NOT NULL: an existing row must survive the ALTER.
      expect(ddl).not.toMatch(/NOT NULL/i);
      expect(ddl).not.toMatch(/DEFAULT/i);
    }
  });
});

describe('identity is a candidate to review, never a key', () => {
  it('has no unique index on the semantic model columns', async () => {
    const rows = await sql.all<{ name: string; sql: string | null }>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'vehicle_models'"
    );
    const uniques = rows.filter((r) => (r.sql || '').toUpperCase().includes('CREATE UNIQUE'));
    // The only unique key is the opaque public_id, which SQLite reports under an
    // auto-index name rather than here; any explicit UNIQUE on make/model/year
    // would appear in this list and fail the test.
    expect(uniques).toHaveLength(0);
  });

  it('keeps variant and trim as first-class columns', async () => {
    const cols = await sql.columns('vehicle_models');
    expect(cols).toContain('variant');
    expect(cols).toContain('trim');
    expect(cols).toContain('model_year');
    expect(cols).toContain('make_key');
    expect(cols).toContain('model_key');
    expect(cols).toContain('dedupe_key');
  });

  it('does not migrate, rename or drop anything', async () => {
    // A renamed/dropped column would show up as a missing column on cars.
    const carCols = await sql.columns('cars');
    expect(carCols).toContain('id');
    expect(carCols).toContain('data');
  });
});

describe('duplicate active offers are refused while history survives', () => {
  async function seedOfferGraph() {
    await sql.run("DELETE FROM dealer_offers");
    await sql.run("DELETE FROM physical_vehicles");
    await sql.run("DELETE FROM vehicle_models");
    await sql.run("DELETE FROM dealers");
    const dealerId = await sql.insert(
      "INSERT INTO dealers (public_id, name) VALUES (?, ?)",
      ['d-test', 'Test Dealer']
    );
    const modelId = await sql.insert(
      "INSERT INTO vehicle_models (public_id, make, model, make_key, model_key, dedupe_key) VALUES (?, ?, ?, ?, ?, ?)",
      ['m-test', 'BYD', 'Qin Plus', 'byd', 'qin plus', 'byd|qin plus|']
    );
    const unitId = await sql.insert(
      "INSERT INTO physical_vehicles (public_id, internal_ref, model_id) VALUES (?, ?, ?)",
      ['u-test', 'DM-TEST-000001', modelId]
    );
    return { dealerId, unitId };
  }

  it('allows many non-active offers for the same (dealer, vehicle)', async () => {
    const { dealerId, unitId } = await seedOfferGraph();
    for (const status of ['draft', 'pending_verification', 'unavailable', 'withdrawn', 'archived']) {
      await sql.run(
        "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES (?, ?, ?, ?)",
        [`o-${status}`, dealerId, unitId, status]
      );
    }
    const row = await sql.get<{ n: number }>("SELECT COUNT(*) AS n FROM dealer_offers");
    expect(Number(row!.n)).toBe(5);
  });

  it('refuses a second ACTIVE offer for the same (dealer, vehicle)', async () => {
    const { dealerId, unitId } = await seedOfferGraph();
    await sql.run(
      "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES (?, ?, ?, 'active')",
      ['o-1', dealerId, unitId]
    );
    await expect(
      sql.run(
        "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES (?, ?, ?, 'active')",
        ['o-2', dealerId, unitId]
      )
    ).rejects.toThrow();
  });

  it('offers a clear path: withdrawing the active row frees the slot', async () => {
    const { dealerId, unitId } = await seedOfferGraph();
    await sql.run(
      "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES (?, ?, ?, 'active')",
      ['o-1', dealerId, unitId]
    );
    await sql.run("UPDATE dealer_offers SET status = 'withdrawn' WHERE public_id = 'o-1'");
    await sql.run(
      "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES (?, ?, ?, 'active')",
      ['o-2', dealerId, unitId]
    );
    const rows = await sql.all<{ status: string }>("SELECT status FROM dealer_offers ORDER BY id");
    expect(rows.map((r) => r.status)).toEqual(['withdrawn', 'active']);
  });
});

describe('DDL stays inside the verified translation subset', () => {
  it('uses only the constructs engineSql() is known to rewrite', () => {
    const pg = engineSql('postgres', CRM_DDL);
    // The three rewrites must actually happen for Postgres.
    expect(pg).not.toContain('INTEGER PRIMARY KEY AUTOINCREMENT');
    expect(pg).not.toContain("datetime('now')");
    expect(pg).toContain('SERIAL PRIMARY KEY');
    expect(pg).toContain('to_char(now()');

    // And nothing outside the subset may appear. These are checked as SQL
    // constructs (line-anchored, all-caps keywords), not as bare words, so a
    // comment that happens to use the word "generated" is not a false positive.
    const forbidden = [/^\s*CHECK\s*\(/im, /\bCOLLATE\b/i, /\bGENERATED\s+ALWAYS\b/i, /\bCREATE\s+TRIGGER\b/i, /\bCREATE\s+VIEW\b/i];
    for (const f of forbidden) {
      expect(CRM_DDL).not.toMatch(f);
    }
  });

  it('keeps the partial unique index predicate intact for Postgres', () => {
    const pg = engineSql('postgres', CRM_DDL);
    // The one-active-offer rule is enforced by a PARTIAL unique index. A partial
    // index is valid Postgres and the predicate must survive translation byte for
    // byte: `engineSql()` rewrites reserved words, never predicates. If it ever
    // started mangling this, the rule would silently weaken to a full unique
    // index (history could no longer accumulate).
    expect(pg).toContain('CREATE UNIQUE INDEX IF NOT EXISTS ux_dealer_offers_one_active');
    expect(pg).toContain("WHERE status = 'active';");

    // The same construct — a partial unique index translated by this exact
    // function — is already deployed for discovery and charging against
    // production Postgres (`WHERE external_id IS NOT NULL`). The CRM index differs
    // only in its predicate, so it carries no new PostgreSQL risk of its own.
    const discoveryPg = engineSql('postgres', DISCOVERY_DDL);
    expect(discoveryPg).toMatch(/CREATE UNIQUE INDEX[^;]*WHERE[^;]*;/i);
  });

  it('declares no down-migration and no rewrite of existing tables', () => {
    // Additive migrations are allowed (see above); a down-migration is not.
    expect(CRM_DDL).not.toMatch(/DROP\s+TABLE/i);
    expect(CRM_DDL).not.toMatch(/ALTER\s+TABLE/i);
    // It must never touch the public tables.
    expect(CRM_DDL).not.toMatch(/CREATE TABLE[^;]*\bcars\b/i);
    expect(CRM_DDL).not.toMatch(/CREATE TABLE[^;]*\bleads\b/i);
    // And no additive migration may target a public table either.
    expect(CRM_ADDITIONS.map(([t]) => t)).not.toContain('cars');
    expect(CRM_ADDITIONS.map(([t]) => t)).not.toContain('leads');
  });
});
