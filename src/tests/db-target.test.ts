import { describe, it, expect } from 'vitest';
import {
  resolveDatabaseTarget,
  isProductionHost,
  redactUrl,
  POSTGRES_ENGINE,
  SQLITE_ENGINE,
} from '../db/target';

/**
 * Tests for the database-target policy (src/db/target.ts).
 *
 * These pin the exact behaviour that closes the production-contact incident:
 * a database URL on its own must never silently select Postgres, and the
 * refusal must never disclose the connection string.
 *
 * The policy is a pure function of the environment it is handed, so each case
 * builds a plain object — no process globals are mutated.
 */
describe('database target policy', () => {
  describe('local development defaults to SQLite', () => {
    it('uses SQLite when nothing is configured', () => {
      const t = resolveDatabaseTarget({});
      expect(t).toMatchObject({ engine: 'sqlite', url: null });
    });

    it('uses SQLite when an explicit empty URL is present (the vitest/verify-server shape)', () => {
      const t = resolveDatabaseTarget({ DATABASE_URL: '', SUPABASE_DB_URL: '', DB_PATH: ':memory:' });
      expect(t.engine).toBe('sqlite');
    });

    it('honours DB_ENGINE=sqlite even when a URL is present', () => {
      const t = resolveDatabaseTarget({
        DB_ENGINE: SQLITE_ENGINE,
        SUPABASE_DB_URL: 'postgres://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
      });
      expect(t).toMatchObject({ engine: 'sqlite', url: null, reason: 'DB_ENGINE=sqlite' });
    });
  });

  describe('the incident shape is refused, not honoured', () => {
    const checkout = {
      SUPABASE_DB_URL: 'postgres://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
      NODE_ENV: 'production', // the checkout's .env really does say this
    };

    it('throws when a database URL is set with no explicit choice', () => {
      expect(() => resolveDatabaseTarget(checkout)).toThrow(/Refusing to start/);
    });

    it('names the variable that is set', () => {
      expect(() => resolveDatabaseTarget(checkout)).toThrow(/SUPABASE_DB_URL is set/);
    });

    it('never prints the connection string or its password', () => {
      let message = '';
      try {
        resolveDatabaseTarget(checkout);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).not.toContain('postgres://');
      expect(message).not.toContain('u:p@');
      // It may name the host, which is not a secret.
      expect(message).toContain('aws-0-eu-west-1.pooler.supabase.com');
    });

    it('says how to proceed, so the refusal is actionable', () => {
      expect(() => resolveDatabaseTarget(checkout)).toThrow(/DB_ENGINE=postgres/);
    });

    it('refuses equally when the alias DATABASE_URL carries the URL', () => {
      expect(() =>
        resolveDatabaseTarget({ DATABASE_URL: 'postgres://u:p@db.example.com:5432/postgres' })
      ).toThrow(/DATABASE_URL is set/);
    });
  });

  describe('explicit Postgres opt-in', () => {
    it('selects Postgres when DB_ENGINE=postgres and a URL exists', () => {
      const url = 'postgres://u:p@127.0.0.1:5432/crm_test';
      const t = resolveDatabaseTarget({ DB_ENGINE: POSTGRES_ENGINE, DATABASE_URL: url });
      expect(t).toMatchObject({ engine: 'postgres', url, reason: 'DB_ENGINE=postgres' });
    });

    it('refuses DB_ENGINE=postgres with no URL at all', () => {
      expect(() => resolveDatabaseTarget({ DB_ENGINE: POSTGRES_ENGINE })).toThrow(
        /neither DATABASE_URL nor SUPABASE_DB_URL/
      );
    });

    it('rejects an unknown DB_ENGINE value rather than guessing', () => {
      expect(() => resolveDatabaseTarget({ DB_ENGINE: 'mysql' })).toThrow(/not understood/);
    });
  });

  describe('a real deployment is still recognised', () => {
    it('uses Postgres on Vercel with a URL set', () => {
      const url = 'postgres://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres';
      const t = resolveDatabaseTarget({ VERCEL: '1', SUPABASE_DB_URL: url });
      expect(t).toMatchObject({ engine: 'postgres', url, reason: 'VERCEL is set' });
    });

    it('does NOT treat a local NODE_ENV=production as a deployment when only the alias is set', () => {
      // This is the crux: the checkout's .env says NODE_ENV=production AND sets
      // SUPABASE_DB_URL. If NODE_ENV alone were the switch, this would connect.
      expect(() =>
        resolveDatabaseTarget({
          NODE_ENV: 'production',
          SUPABASE_DB_URL: 'postgres://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
        })
      ).toThrow(/Refusing to start/);
    });

    it('accepts NODE_ENV=production with the documented DATABASE_URL', () => {
      const url = 'postgres://u:p@db.example.com:5432/postgres';
      const t = resolveDatabaseTarget({ NODE_ENV: 'production', DATABASE_URL: url });
      expect(t).toMatchObject({ engine: 'postgres', url });
    });

    it('still refuses on a deploy-shaped env with no URL', () => {
      expect(resolveDatabaseTarget({ VERCEL: '1' }).engine).toBe('sqlite');
    });
  });

  describe('production host detection', () => {
    it('flags Supabase and pooler hosts', () => {
      expect(isProductionHost('postgres://u:p@db.zeyucmddrkygaoapeijd.supabase.co:5432/postgres')).toBe(true);
      expect(isProductionHost('postgres://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres')).toBe(true);
    });

    it('treats loopback as local', () => {
      expect(isProductionHost('postgres://u:p@127.0.0.1:5432/crm_test')).toBe(false);
      expect(isProductionHost('postgres://u:p@localhost:5432/crm_test')).toBe(false);
    });

    it('treats any other remote host as production, erring safe', () => {
      expect(isProductionHost('postgres://u:p@db.example.com:5432/postgres')).toBe(true);
    });

    it('treats an unparseable string as production', () => {
      expect(isProductionHost('not a url')).toBe(true);
    });
  });

  describe('redaction', () => {
    it('returns host and port only', () => {
      expect(redactUrl('postgres://user:secret@host.example.com:6543/db')).toBe('host.example.com:6543');
    });

    it('never leaks the password', () => {
      expect(redactUrl('postgres://u:sup3rs3cret@host.example.com/db')).not.toContain('sup3rs3cret');
    });

    it('describes an unparseable string without echoing it', () => {
      expect(redactUrl('%%%')).toBe('<unparseable connection string>');
    });
  });
});
