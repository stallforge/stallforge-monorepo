-- First-run setup: the hash of the one-time token and the recorded stage of the instance.
CREATE TABLE setup_token (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE instance_stage (
  id TEXT PRIMARY KEY,
  stage TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (stage IN ('setup', 'system', 'commerce'))
);
