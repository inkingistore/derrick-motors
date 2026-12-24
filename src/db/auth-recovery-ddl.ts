/** Owner-issued password-recovery codes (additive, non-destructive). */
export const AUTH_RECOVERY_DDL = `
  CREATE TABLE IF NOT EXISTS auth_recovery_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    code_hash TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    requested_at TEXT NOT NULL DEFAULT (datetime('now')),
    issued_at TEXT,
    expires_at TEXT,
    used_at TEXT,
    revoked_at TEXT,
    issued_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_auth_recovery_employee ON auth_recovery_codes(employee_id);
  CREATE INDEX IF NOT EXISTS idx_auth_recovery_email ON auth_recovery_codes(email, status);
  CREATE INDEX IF NOT EXISTS idx_auth_recovery_status ON auth_recovery_codes(status);
`;
