-- Idempotency entries, inbound event ids, number series and issued numbers. All four carry the scope columns.
CREATE TABLE idempotency_keys (
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  caller TEXT NOT NULL,
  route TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  result_json TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  expires_at TEXT,
  PRIMARY KEY (tenant_id, store_id, caller, route, idem_key),
  CHECK (state IN ('in_flight', 'completed'))
);

CREATE INDEX idempotency_keys_started ON idempotency_keys (state, started_at);
CREATE INDEX idempotency_keys_expiry ON idempotency_keys (expires_at);

CREATE TABLE inbound_events (
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  source TEXT NOT NULL,
  event_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, store_id, source, event_id)
);

CREATE TABLE number_series (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  include_year INTEGER NOT NULL,
  pad_width INTEGER NOT NULL,
  start_value BIGINT NOT NULL,
  next_value BIGINT NOT NULL,
  scope_level TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, store_id, name),
  CHECK (scope_level IN ('store', 'tenant')),
  CHECK (include_year IN (0, 1)),
  CHECK (pad_width >= 1 AND pad_width <= 12),
  CHECK (start_value >= 1)
);

CREATE TABLE number_issued (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  series_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  formatted TEXT NOT NULL,
  document_type TEXT NOT NULL,
  document_id TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  voided_at TEXT,
  void_reason TEXT,
  UNIQUE (series_id, seq),
  FOREIGN KEY (series_id) REFERENCES number_series (id)
);

CREATE INDEX number_issued_document ON number_issued (series_id, document_type, document_id);
