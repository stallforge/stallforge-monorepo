-- Plugin registry, approvals and the last applied table declaration of each plugin.
CREATE TABLE plugin_registry (
  name TEXT PRIMARY KEY,
  version TEXT,
  plugin_type TEXT,
  trust TEXT,
  source TEXT NOT NULL,
  dir TEXT NOT NULL,
  required INTEGER NOT NULL,
  state TEXT NOT NULL,
  reason_code TEXT,
  reason TEXT,
  bundle_sha256 TEXT,
  manifest_sha256 TEXT,
  capabilities_hash TEXT,
  updated_at TEXT NOT NULL,
  CHECK (required IN (0, 1)),
  CHECK (state IN ('installed', 'awaiting_approval', 'active', 'refused', 'deactivated', 'dormant'))
);

CREATE TABLE plugin_approvals (
  id TEXT PRIMARY KEY,
  plugin TEXT NOT NULL,
  version TEXT NOT NULL,
  capabilities_hash TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  suite_passed INTEGER NOT NULL,
  UNIQUE (plugin, version, capabilities_hash),
  CHECK (suite_passed IN (0, 1))
);

CREATE TABLE plugin_declarations (
  plugin TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  declaration TEXT NOT NULL,
  checksum TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
