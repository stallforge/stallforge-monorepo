-- Customer sessions. The secret is shown once at issue time; only its tagged hash is stored.
CREATE TABLE customer_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

CREATE INDEX customer_sessions_customer ON customer_sessions (tenant_id, store_id, customer_id);
CREATE INDEX customer_sessions_expiry ON customer_sessions (expires_at);
