-- Publishable keys and store hosts. Both are read before any scope exists, so they carry for_tenant and for_store rather
-- than tenant_id and store_id and stay instance-level. A key is stored only as a tagged hash.
CREATE TABLE publishable_keys (
  id TEXT PRIMARY KEY,
  for_tenant TEXT NOT NULL,
  for_store TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  allowed_origins TEXT NOT NULL DEFAULT '[]',
  allowed_routes TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  UNIQUE (key_hash),
  CHECK (status IN ('active', 'revoked')),
  FOREIGN KEY (for_tenant) REFERENCES tenants (id)
);

CREATE INDEX publishable_keys_store ON publishable_keys (for_tenant, for_store, status);

CREATE TABLE store_hosts (
  host TEXT PRIMARY KEY,
  for_tenant TEXT NOT NULL,
  for_store TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (host = lower(host)),
  FOREIGN KEY (for_tenant) REFERENCES tenants (id)
);

CREATE INDEX store_hosts_store ON store_hosts (for_tenant, for_store);
