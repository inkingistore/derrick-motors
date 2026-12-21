/** Append-only customer assignment history and follow-up task tables. */
export const WORK_DDL = `
  CREATE TABLE IF NOT EXISTS customer_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    assigned_by TEXT NOT NULL,
    assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT,
    ended_by TEXT,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_customer_assignments_current ON customer_assignments(customer_id, ended_at);
  CREATE INDEX IF NOT EXISTS idx_customer_assignments_employee ON customer_assignments(employee_id, ended_at);
  CREATE TABLE IF NOT EXISTS followup_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL,
    assigned_employee_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    due_at TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT 'normal',
    status TEXT NOT NULL DEFAULT 'open',
    category TEXT NOT NULL DEFAULT 'general',
    outcome TEXT,
    outcome_note TEXT,
    reminder_due_sent_at TEXT,
    reminder_overdue_sent_at TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    cancelled_at TEXT,
    archived_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_followup_tasks_due ON followup_tasks(status, due_at);
  CREATE INDEX IF NOT EXISTS idx_followup_tasks_owner ON followup_tasks(assigned_employee_id, status);
  CREATE INDEX IF NOT EXISTS idx_followup_tasks_customer ON followup_tasks(customer_id, status, due_at);
`;

/** Additive migrations for existing databases. */
export const WORK_ADDITIONS: Array<[string, string, string]> = [
  ['followup_tasks', 'category', "TEXT NOT NULL DEFAULT 'general'"],
  ['followup_tasks', 'outcome', 'TEXT'],
  ['followup_tasks', 'outcome_note', 'TEXT'],
  ['followup_tasks', 'reminder_due_sent_at', 'TEXT'],
  ['followup_tasks', 'reminder_overdue_sent_at', 'TEXT'],
  ['followup_tasks', 'cancelled_at', 'TEXT'],
];
