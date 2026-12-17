import { beforeEach, describe, expect, it, vi } from 'vitest';

type ExecCall = string;

function makePgSqlMock() {
  const calls: ExecCall[] = [];
  let aborted = false;
  let savepointActive = false;

  // Simulate an existing production DB missing reply_to_message_id on whatsapp_messages.
  const tableColumns: Record<string, string[]> = {
    whatsapp_messages: ['id', 'wamid', 'phone', 'direction', 'message_type', 'body', 'created_at'],
    whatsapp_conversations: ['id', 'public_id', 'customer_phone', 'status', 'created_at', 'updated_at'],
    employee_whatsapp_numbers: ['id', 'employee_id', 'phone_number_id', 'waba_id', 'display_number', 'connection_status', 'verification_status', 'created_at', 'updated_at'],
  };

  const sql = {
    engine: 'postgres' as const,
    nowExpr: "to_char(now(), 'YYYY-MM-DD HH24:MI:SS')",
    addInit(task: () => Promise<void>) {
      // expose for test
      (sql as any)._task = task;
    },
    async exec(statement: string) {
      calls.push(statement);
      const upper = statement.toUpperCase().trim();

      if (upper.startsWith('SAVEPOINT ')) {
        if (aborted) throw new Error('current transaction is aborted, commands ignored until end of transaction block');
        savepointActive = true;
        return;
      }
      if (upper.startsWith('RELEASE SAVEPOINT ')) {
        if (aborted) throw new Error('current transaction is aborted, commands ignored until end of transaction block');
        savepointActive = false;
        return;
      }
      if (upper.startsWith('ROLLBACK TO SAVEPOINT ')) {
        // This is the only command allowed when aborted.
        aborted = false;
        savepointActive = false;
        return;
      }

      if (aborted) {
        throw new Error('current transaction is aborted, commands ignored until end of transaction block');
      }

      // Simulate the exact production failure: DDL creates index on a column that
      // does not exist yet on an older DB.
      if (upper.includes('CREATE INDEX') && upper.includes('IDX_WHATSAPP_MESSAGES_REPLY_TO')) {
        const cols = tableColumns.whatsapp_messages || [];
        if (!cols.includes('reply_to_message_id')) {
          aborted = true;
          throw new Error('column "reply_to_message_id" does not exist');
        }
      }

      // Apply ADD COLUMN so the retry can succeed.
      const addMatch = statement.match(/ALTER TABLE\s+([a-zA-Z0-9_]+)\s+ADD COLUMN\s+([a-zA-Z0-9_]+)\s+/i);
      if (addMatch) {
        const [, table, column] = addMatch;
        const cols = tableColumns[table] || (tableColumns[table] = []);
        if (!cols.includes(column)) cols.push(column);
        return;
      }

      // Other DDL statements succeed.
      return;
    },
    async columns(table: string) {
      calls.push(`COLUMNS:${table}`);
      if (aborted) throw new Error('current transaction is aborted, commands ignored until end of transaction block');
      return [...(tableColumns[table] || [])];
    },
  };

  return { sql, calls, tableColumns };
}

function makeSqliteSqlMock() {
  const calls: ExecCall[] = [];
  const tableColumns: Record<string, string[]> = {
    whatsapp_messages: ['id', 'wamid', 'phone', 'direction', 'message_type', 'body', 'created_at'],
    whatsapp_conversations: ['id', 'public_id', 'customer_phone', 'status', 'created_at', 'updated_at'],
    employee_whatsapp_numbers: ['id', 'employee_id', 'phone_number_id', 'waba_id', 'display_number', 'connection_status', 'verification_status', 'created_at', 'updated_at'],
  };
  const sql = {
    engine: 'sqlite' as const,
    nowExpr: "datetime('now')",
    addInit(task: () => Promise<void>) {
      (sql as any)._task = task;
    },
    async exec(statement: string) {
      calls.push(statement);
      // Simulate older SQLite DB where initial DDL pass may fail before additions.
      if (statement.toUpperCase().includes('CREATE INDEX') && statement.toUpperCase().includes('IDX_WHATSAPP_MESSAGES_REPLY_TO')) {
        const cols = tableColumns.whatsapp_messages || [];
        if (!cols.includes('reply_to_message_id')) {
          throw new Error('no such column: reply_to_message_id');
        }
      }
      const addMatch = statement.match(/ALTER TABLE\s+([a-zA-Z0-9_]+)\s+ADD COLUMN\s+([a-zA-Z0-9_]+)\s+/i);
      if (addMatch) {
        const [, table, column] = addMatch;
        const cols = tableColumns[table] || (tableColumns[table] = []);
        if (!cols.includes(column)) cols.push(column);
      }
    },
    async columns(table: string) {
      calls.push(`COLUMNS:${table}`);
      return [...(tableColumns[table] || [])];
    },
  };
  return { sql, calls, tableColumns };
}

describe('ensureWhatsAppSchema', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('recovers on PostgreSQL when initial DDL fails due to missing reply_to_message_id column (savepoint rollback)', async () => {
    const { sql, calls, tableColumns } = makePgSqlMock();
    vi.doMock('../db/connection', () => ({ sql }));
    vi.doMock('../db/driver', () => ({ engineSql: (_engine: string, ddl: string) => ddl }));

    const mod = await import('../db/whatsapp-schema.js');
    mod.ensureWhatsAppSchema();

    const task = (sql as any)._task as () => Promise<void>;
    expect(typeof task).toBe('function');

    await expect(task()).resolves.toBeUndefined();

    // The missing column is added by the additions pass after savepoint rollback.
    expect(tableColumns.whatsapp_messages).toContain('reply_to_message_id');

    // Savepoint protected the initial DDL pass and allowed recovery.
    expect(calls).toContain('SAVEPOINT whatsapp_ddl');
    expect(calls).toContain('ROLLBACK TO SAVEPOINT whatsapp_ddl');
    // Final DDL retry ran (index creation succeeds after column addition).
    const ddlExecs = calls.filter((c) => c.toUpperCase().includes('CREATE INDEX') && c.toUpperCase().includes('IDX_WHATSAPP_MESSAGES_REPLY_TO'));
    expect(ddlExecs.length).toBeGreaterThanOrEqual(2);
    // No aborted-transaction leakage: additions/columns ran after rollback.
    expect(calls.some((c) => c.startsWith('COLUMNS:whatsapp_messages'))).toBe(true);
  });

  it('keeps SQLite behavior: no savepoints, additions then retry after DDL failure', async () => {
    const { sql, calls, tableColumns } = makeSqliteSqlMock();
    vi.doMock('../db/connection', () => ({ sql }));
    vi.doMock('../db/driver', () => ({ engineSql: (_engine: string, ddl: string) => ddl }));

    const mod = await import('../db/whatsapp-schema.js');
    mod.ensureWhatsAppSchema();

    const task = (sql as any)._task as () => Promise<void>;
    await expect(task()).resolves.toBeUndefined();

    expect(tableColumns.whatsapp_messages).toContain('reply_to_message_id');
    expect(calls.some((c) => c.toUpperCase().includes('SAVEPOINT'))).toBe(false);
    expect(calls.some((c) => c.startsWith('COLUMNS:whatsapp_messages'))).toBe(true);
  });
});
