-- Plugin registries (instance level) and the last verified state of each.
CREATE TABLE registries (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  root_key_id TEXT,
  root_public_key TEXT,
  root_fingerprint TEXT,
  enabled INTEGER NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (kind IN ('official', 'added')),
  CHECK (enabled IN (0, 1)),
  CHECK (substr(url, 1, 8) = 'https://')
);

CREATE TABLE registry_state (
  registry_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  reason TEXT,
  highest_version BIGINT NOT NULL,
  index_sha256 TEXT,
  index_json TEXT,
  issued_at TEXT,
  expires_at TEXT,
  fetched_at TEXT,
  last_error TEXT,
  CHECK (status IN ('never', 'ok', 'refused', 'unreachable'))
);
