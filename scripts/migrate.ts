/**
 * Explicit additive-schema migration for PostgreSQL.
 *
 * The application also creates its schema on first boot, but a production
 * migration should be a deliberate, observable step. This command runs exactly
 * the same `ensure*Schema()` init tasks in the application's order, through the
 * shared driver (including the transaction-scoped advisory lock), and then
 * verifies that the required tables and columns exist.
 *
 * Safety rules:
 *  - It never reads `.env`; pass the target explicitly in the shell.
 *  - `DB_ENGINE=postgres` is required.
 *  - A non-loopback target needs `--confirm-production`, `--backup-verified`,
 *    and `--backup-file`; the backup is checked for the PGDMP magic, its
 *    SHA-256 (when supplied), and a dbname that matches the target.
 *  - `--dry-run` prints the plan without importing the database layer, so it
 *    cannot open a socket even to an unreachable host.
 *
 * The database modules are imported only after every safety check has passed.
 * They queue schema work as a side effect of import, and that work starts
 * immediately, so importing them earlier would connect before the guard.
 *
 * Usage:
 *   $env:DB_ENGINE='postgres'
 *   $env:DATABASE_URL='postgres://...'
 *   npm run migrate -- --dry-run
 *   npm run migrate
 *   npm run migrate -- --confirm-production --backup-verified
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

const REQUIRED_TABLES = [
  'contract_sequences',
  'contracts',
  'contract_versions',
  'contract_installments',
  'contract_payments',
  'contract_payment_allocations',
  'contract_payment_reversals',
  'contract_documents',
  'contract_approval_history',
  'contract_ownership_transfers',
  'contract_commission_links',
  'customers',
  'customer_consent_events',
  'customer_roles',
  'broker_applications',
  'vehicle_requests',
  'vehicle_request_brokers',
  'vehicle_request_distributions',
  'whatsapp_templates',
  'whatsapp_messages',
  'whatsapp_conversations',
  'whatsapp_conversation_notes',
  'whatsapp_manual_sends',
  'whatsapp_webhook_events',
  'whatsapp_labels',
  'whatsapp_conversation_labels',
  'auth_sessions',
  'auth_login_events',
];

const REQUIRED_COLUMNS: Record<string, string[]> = {
  customers: ['whatsapp_opt_in', 'whatsapp_opt_in_at', 'whatsapp_opt_in_source', 'whatsapp_opt_out_at'],
  vehicle_requests: ['whatsapp_template_parameters', 'whatsapp_template_name', 'whatsapp_template_language'],
  vehicle_request_distributions: [
    'skip_reason', 'retry_count', 'next_retry_at', 'claimed_by', 'claimed_at', 'lease_expires_at',
  ],
  whatsapp_messages: [
    'phone_number_id', 'employee_id', 'conversation_id',
    'reply_to_wamid', 'reply_to_message_id', 'reply_to_preview',
    'media_id', 'media_mime_type', 'media_filename', 'media_size', 'media_sha256', 'media_storage_path', 'media_status',
  ],
};

function usage(): void {
  console.log(`Usage: npm run migrate -- [options]

Options:
  --dry-run              Print the target and plan without connecting.
  --confirm-production   Required for a non-loopback target.
  --backup-verified      Required with --confirm-production; also requires --backup-file.
  --backup-file <path>   Custom-format dump to validate (PGDMP magic, SHA-256, dbname).
  --backup-sha256 <hex>  Expected SHA-256 of the backup file.
  --help                 Show this help.

Environment (never read from .env by this command):
  DB_ENGINE=postgres
  DATABASE_URL or SUPABASE_DB_URL
  PG_BIN or PG_RESTORE   PostgreSQL 17 pg_restore used to inspect the backup.
`);
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/** Host, port and database only; never user, password or query parameters. */
function redactUrl(value: string): string {
  try {
    const parsed = new URL(value);
    const port = parsed.port || '5432';
    return `${parsed.hostname}:${port}${parsed.pathname}`;
  } catch {
    return '(unparseable URL)';
  }
}

function findPgRestore(): string | null {
  if (process.env.PG_RESTORE) return process.env.PG_RESTORE;
  const executable = process.platform === 'win32' ? 'pg_restore.exe' : 'pg_restore';
  if (process.env.PG_BIN) {
    const candidate = join(process.env.PG_BIN, executable);
    if (existsSync(candidate)) return candidate;
  }
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, executable);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

interface BackupCheck {
  path: string;
  bytes: number;
  sha256: string;
  dumpDatabase: string;
}

/**
 * Validate the backup that authorises a production migration. This is a real
 * check, not an operator assertion: the file must be a non-empty custom-format
 * dump (PGDMP magic), its SHA-256 must match when one is supplied, and the
 * database recorded in the archive must be the database being migrated.
 */
function verifyBackup(file: string, expectedSha: string | undefined, targetDatabase: string): BackupCheck {
  const resolved = resolve(file);
  if (!existsSync(resolved)) throw new Error(`Backup file not found: ${resolved}`);
  const stat = statSync(resolved);
  if (!stat.isFile() || stat.size === 0) throw new Error(`Backup path is not a non-empty file: ${resolved}`);

  const contents = readFileSync(resolved);
  if (contents.subarray(0, 5).toString('ascii') !== 'PGDMP') {
    throw new Error(`Backup file is not a PostgreSQL custom-format dump (missing PGDMP magic): ${resolved}`);
  }
  const sha256 = createHash('sha256').update(contents).digest('hex');
  if (expectedSha && sha256.toLowerCase() !== expectedSha.trim().toLowerCase()) {
    throw new Error(`Backup SHA-256 mismatch: expected ${expectedSha.trim().toLowerCase()}, got ${sha256}.`);
  }

  const pgRestore = findPgRestore();
  if (!pgRestore) {
    throw new Error('pg_restore is required to validate the backup archive. Set PG_BIN (PostgreSQL 17 bin) or PG_RESTORE.');
  }
  let toc: string;
  try {
    toc = execFileSync(pgRestore, ['--list', resolved], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    throw new Error(`pg_restore --list failed for ${resolved}: ${(err as Error).message}`);
  }
  const dbnameMatch = toc.match(/^;\s+dbname:\s+(.+)$/m);
  if (!dbnameMatch) throw new Error(`Could not read the source database name from the backup archive: ${resolved}`);
  const dumpDatabase = dbnameMatch[1].trim();
  if (dumpDatabase !== targetDatabase) {
    throw new Error(`Backup source database "${dumpDatabase}" does not match the target database "${targetDatabase}". Refusing to migrate.`);
  }

  return { path: resolved, bytes: stat.size, sha256, dumpDatabase };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const flags = new Set<string>();
  const options = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.add('--help');
    } else if (arg === '--dry-run' || arg === '--confirm-production' || arg === '--backup-verified') {
      flags.add(arg);
    } else if (arg === '--backup-file' || arg === '--backup-sha256') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value.`);
      options.set(arg, value);
      i++;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (flags.has('--help')) {
    usage();
    return;
  }

  const engine = (process.env.DB_ENGINE || '').trim().toLowerCase();
  const url = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
  if (engine !== 'postgres') {
    throw new Error('DB_ENGINE=postgres is required. This command never reads .env; set it in the shell.');
  }
  if (!url) {
    throw new Error('DATABASE_URL (or SUPABASE_DB_URL) is required. This command never reads .env.');
  }

  let host: string;
  let targetDatabase: string;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    targetDatabase = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  } catch {
    throw new Error('The database URL is not a valid URL.');
  }
  if (!targetDatabase) throw new Error('The database URL does not name a database.');

  const loopback = isLoopbackHost(host);
  console.log(`[migrate] target: postgres at ${redactUrl(url)} (${loopback ? 'loopback' : 'non-loopback'})`);

  if (!loopback) {
    if (!flags.has('--confirm-production')) {
      throw new Error('Refusing a non-loopback target. Re-run with --confirm-production after reviewing the plan.');
    }
    if (!flags.has('--backup-verified')) {
      throw new Error('A verified backup is required before a production migration. Re-run with --backup-verified.');
    }
    if (!options.has('--backup-file')) {
      throw new Error('A backup file is required with --backup-verified. Pass --backup-file <path> and optionally --backup-sha256 <hex>.');
    }
  }

  const backupFile = options.get('--backup-file');
  if (backupFile) {
    const check = verifyBackup(backupFile, options.get('--backup-sha256'), targetDatabase);
    console.log(`[migrate] backup: ${check.path} (${check.bytes} bytes)`);
    console.log(`[migrate] backup sha256: ${check.sha256}`);
    console.log(`[migrate] backup database: ${check.dumpDatabase} (matches target)`);
  }

  const plan = [
    'CORE_DDL (queued by the connection)',
    'customer schema',
    'CRM / partnership / finance / loan schema',
    'employee schema',
    'work schema',
    'WhatsApp schema',
    'broker application schema',
    'vehicle request schema',
    'contract schema',
  ];
  if (flags.has('--dry-run')) {
    console.log('[migrate] dry run; would apply in this order:');
    for (const step of plan) console.log(`  - ${step}`);
    console.log('[migrate] no connection opened, no DDL executed.');
    return;
  }

  // Import only after the target has passed every guard. Importing `connection`
  // queues CORE_DDL; importing `crm-schema` queues the customer and CRM tasks.
  const { sql } = await import('../src/db/connection.js');
  await import('../src/db/crm-schema.js');
  const { ensureEmployeeSchema } = await import('../src/db/employee-schema.js');
  const { ensureAuthSessionSchema } = await import('../src/db/auth-session-schema.js');
  const { ensureWorkSchema } = await import('../src/db/work-schema.js');
  const { ensureWhatsAppSchema } = await import('../src/db/whatsapp-schema.js');
  const { ensureBrokerApplicationSchema } = await import('../src/db/broker-application-schema.js');
  const { ensureVehicleRequestSchema } = await import('../src/db/vehicle-request-schema.js');
  const { ensureContractSchema } = await import('../src/db/contract-schema.js');

  ensureEmployeeSchema();
  ensureAuthSessionSchema();
  ensureWorkSchema();
  ensureWhatsAppSchema();
  ensureBrokerApplicationSchema();
  ensureVehicleRequestSchema();
  ensureContractSchema();

  // The first query drains the init chain; each task runs under the driver's
  // transaction-scoped advisory lock.
  await sql.get('SELECT 1 AS migration_probe');

  const tables = await sql.all<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema='public' ORDER BY table_name`,
  );
  const present = new Set(tables.map((row) => row.table_name));
  const missingTables = REQUIRED_TABLES.filter((table) => !present.has(table));

  const missingColumns: string[] = [];
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    if (!present.has(table)) continue;
    const existing = await sql.columns(table);
    for (const column of columns) {
      if (!existing.includes(column)) missingColumns.push(`${table}.${column}`);
    }
  }

  if (missingTables.length || missingColumns.length) {
    if (missingTables.length) console.error(`[migrate] missing tables: ${missingTables.join(', ')}`);
    if (missingColumns.length) console.error(`[migrate] missing columns: ${missingColumns.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  console.log(`[migrate] schema ready: ${present.size} public tables; all required objects present.`);
}

main().catch((err) => {
  console.error(`[migrate] failed: ${(err as Error)?.message || 'unknown error'}`);
  process.exitCode = 1;
});
