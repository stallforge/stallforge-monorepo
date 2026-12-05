-- Identity, credentials, sessions, one-time links and the notification outbox.
CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL,
  email_verified INTEGER NOT NULL,
  display_name TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  status TEXT NOT NULL,
  auth_epoch BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (email_normalized),
  CHECK (email_verified IN (0, 1)),
  CHECK (actor_type IN ('staff', 'partner')),
  CHECK (status IN ('active', 'disabled'))
);

CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  hash TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  failed_count BIGINT NOT NULL,
  lock_level BIGINT NOT NULL,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (identity_id, kind),
  FOREIGN KEY (identity_id) REFERENCES identities (id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  auth_epoch BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip TEXT,
  user_agent TEXT,
  UNIQUE (token_hash),
  FOREIGN KEY (identity_id) REFERENCES identities (id)
);

CREATE INDEX sessions_identity ON sessions (identity_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE auth_tokens (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  UNIQUE (token_hash),
  CHECK (purpose IN ('password_reset', 'email_verify')),
  FOREIGN KEY (identity_id) REFERENCES identities (id)
);

CREATE INDEX auth_tokens_identity ON auth_tokens (identity_id, purpose, created_at);

CREATE TABLE outbox_messages (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  recipient TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  sent_at TEXT,
  CHECK (status IN ('pending', 'sent', 'failed'))
);

CREATE INDEX outbox_pending ON outbox_messages (status, created_at);
