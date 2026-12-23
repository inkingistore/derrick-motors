/** Authentication session and login-event tables (additive, non-destructive). */
export const AUTH_SESSION_DDL = `
  CREATE TABLE IF NOT EXISTS auth_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sid_hash TEXT NOT NULL UNIQUE,
    principal_type TEXT NOT NULL,
    principal_id TEXT NOT NULL,
    employee_id INTEGER,
    email TEXT,
    role TEXT,
    device_type TEXT,
    os TEXT,
    browser TEXT,
    ip_address TEXT,
    user_agent TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT,
    logged_out_at TEXT,
    revoked_at TEXT,
    revoked_by TEXT,
    revoke_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_employee ON auth_sessions(employee_id);
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_principal ON auth_sessions(principal_type, principal_id);
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_status ON auth_sessions(status);

  CREATE TABLE IF NOT EXISTS auth_login_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    principal_type TEXT,
    principal_id TEXT,
    employee_id INTEGER,
    email TEXT,
    success INTEGER NOT NULL DEFAULT 0,
    failure_reason TEXT,
    ip_address TEXT,
    user_agent TEXT,
    device_type TEXT,
    os TEXT,
    browser TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_auth_login_events_email ON auth_login_events(email);
  CREATE INDEX IF NOT EXISTS idx_auth_login_events_created ON auth_login_events(created_at);
`;
