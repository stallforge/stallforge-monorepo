-- MFA factors, challenges and recovery codes (instance-level, keyed by identity).
CREATE TABLE mfa_factors (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  vault_name TEXT NOT NULL,
  status TEXT NOT NULL,
  last_step BIGINT NOT NULL,
  failed_count BIGINT NOT NULL,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  UNIQUE (identity_id, kind),
  CHECK (kind IN ('totp')),
  CHECK (status IN ('pending', 'active')),
  FOREIGN KEY (identity_id) REFERENCES identities (id)
);

CREATE INDEX mfa_factors_identity ON mfa_factors (identity_id);

CREATE TABLE mfa_challenges (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts BIGINT NOT NULL,
  consumed_at TEXT,
  UNIQUE (token_hash),
  FOREIGN KEY (identity_id) REFERENCES identities (id)
);

CREATE INDEX mfa_challenges_identity ON mfa_challenges (identity_id);

CREATE TABLE mfa_recovery_codes (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT,
  UNIQUE (code_hash),
  FOREIGN KEY (identity_id) REFERENCES identities (id)
);

CREATE INDEX mfa_recovery_codes_identity ON mfa_recovery_codes (identity_id);

ALTER TABLE roles ADD COLUMN require_mfa INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT 'full';
