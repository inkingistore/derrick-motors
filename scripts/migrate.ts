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
 *  - A non-loopback target needs BOTH `--confirm-production` and
 *    `--backup-verified`; the command never prints the connection string.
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

const REQUIRED_TABLES = [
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
];

const REQUIRED_COLUMNS: Record<string, string[]> = {
  customers: ['whatsapp_opt_in', 'whatsapp_opt_in_at', 'whatsapp_opt_in_source', 'whatsapp_opt_out_at'],
  vehicle_requests: ['whatsapp_template_parameters', 'whatsapp_template_name', 'whatsapp_template_language'],
  vehicle_request_distributions: [
    'skip_reason', 'retry_count', 'next_retry_at', 'claimed_by', 'claimed_at', 'lease_expires_at',
  ],
  whatsapp_messages: ['phone_number_id', 'employee_id', 'conversation_id'],
};

function usage(): void {
  console.log(`Usage: npm run migrate -- [options]

Options:
  --dry-run              Print the target and plan without connecting.
  --confirm-production   Required for a non-loopback target.
  --backup-verified      Required with --confirm-production after a verified backup.
  --help                 Show this help.

Environment (never read from .env by this command):
  DB_ENGINE=postgres
  DATABASE_URL or SUPABASE_DB_URL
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

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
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
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error('The database URL is not a valid URL.');
  }
  const loopback = isLoopbackHost(host);
  console.log(`[migrate] target: postgres at ${redactUrl(url)} (${loopback ? 'loopback' : 'non-loopback'})`);

  if (!loopback) {
    if (!args.has('--confirm-production')) {
      throw new Error('Refusing a non-loopback target. Re-run with --confirm-production after reviewing the plan.');
    }
    if (!args.has('--backup-verified')) {
      throw new Error('A verified backup is required before a production migration. Re-run with --backup-verified.');
    }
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
  ];
  if (args.has('--dry-run')) {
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
  const { ensureWorkSchema } = await import('../src/db/work-schema.js');
  const { ensureWhatsAppSchema } = await import('../src/db/whatsapp-schema.js');
  const { ensureBrokerApplicationSchema } = await import('../src/db/broker-application-schema.js');
  const { ensureVehicleRequestSchema } = await import('../src/db/vehicle-request-schema.js');

  ensureEmployeeSchema();
  ensureWorkSchema();
  ensureWhatsAppSchema();
  ensureBrokerApplicationSchema();
  ensureVehicleRequestSchema();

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
