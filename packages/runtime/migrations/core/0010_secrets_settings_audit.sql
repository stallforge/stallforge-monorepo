-- Encrypted secrets, settings and the audit log.
CREATE TABLE secrets (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  key_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner, name)
);

CREATE TABLE settings (
  id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL,
  tenant_id TEXT,
  store_id TEXT,
  owner TEXT NOT NULL,
  setting_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  version BIGINT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  UNIQUE (scope_key, owner, setting_key)
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  tenant_id TEXT,
  store_id TEXT,
  outcome TEXT NOT NULL,
  details_json TEXT NOT NULL,
  request_id TEXT,
  CHECK (outcome IN ('success', 'denied', 'failure'))
);

CREATE INDEX audit_log_time ON audit_log (occurred_at);
CREATE INDEX audit_log_actor ON audit_log (actor_type, actor_id, occurred_at);
CREATE INDEX audit_log_action ON audit_log (action, occurred_at);
