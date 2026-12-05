-- contract-step: src/providers/lock.mjs
-- Scope columns on lock leases: tenant and store with the platform default; unique per scope.
CREATE TABLE lock_leases_scoped (
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,
  token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, store_id, name)
);

INSERT INTO lock_leases_scoped (tenant_id, store_id, name, owner, token, expires_at)
SELECT 'platform', 'platform', name, owner, token, expires_at FROM lock_leases;

DROP TABLE lock_leases;
ALTER TABLE lock_leases_scoped RENAME TO lock_leases;
