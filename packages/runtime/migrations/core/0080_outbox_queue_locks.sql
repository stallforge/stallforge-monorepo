-- Domain event outbox, consumer ledger, database queue, lock leases, shared cache invalidations and job ticks.
CREATE TABLE event_outbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  entity_version INTEGER NOT NULL,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  available_at TEXT NOT NULL,
  claimed_by TEXT,
  claimed_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  done_at TEXT,
  UNIQUE (tenant_id, store_id, entity_type, entity_id, entity_version),
  CHECK (status IN ('pending', 'done', 'dead')),
  CHECK (entity_version >= 1)
);

CREATE INDEX event_outbox_claim ON event_outbox (tenant_id, store_id, status, available_at);
CREATE INDEX event_outbox_done ON event_outbox (status, done_at);

CREATE TABLE processed_events (
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  subscriber TEXT NOT NULL,
  event_id TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, store_id, subscriber, event_id)
);

CREATE TABLE job_queue (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  queue TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  dedupe_key TEXT,
  attempts INTEGER NOT NULL,
  available_at TEXT NOT NULL,
  reserved_until TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, store_id, queue, dedupe_key)
);

CREATE INDEX job_queue_ready ON job_queue (tenant_id, store_id, queue, available_at);

CREATE TABLE lock_leases (
  name TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  token TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE cache_invalidations (
  id TEXT PRIMARY KEY,
  cache_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  origin TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (kind IN ('key', 'prefix', 'all'))
);

CREATE INDEX cache_invalidations_time ON cache_invalidations (created_at);

CREATE TABLE job_ticks (
  job_key TEXT NOT NULL,
  tick TEXT NOT NULL,
  ran_at TEXT NOT NULL,
  runner TEXT NOT NULL,
  PRIMARY KEY (job_key, tick)
);
