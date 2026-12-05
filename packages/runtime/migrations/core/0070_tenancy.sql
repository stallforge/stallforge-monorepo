-- Tenants and stores. The default tenant and default store are created when the instance first becomes a commerce instance.
CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  default_marker TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (default_marker),
  CHECK (status IN ('active', 'suspended')),
  CHECK (default_marker IS NULL OR default_marker = 'default')
);

CREATE TABLE stores (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  default_marker TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, default_marker),
  CHECK (status IN ('active', 'suspended')),
  CHECK (default_marker IS NULL OR default_marker = 'default'),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

CREATE INDEX stores_tenant ON stores (tenant_id, status);
