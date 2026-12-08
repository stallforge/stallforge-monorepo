-- Open warnings about installed plugins and registries. Instance level.
CREATE TABLE registry_notices (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL,
  plugin TEXT NOT NULL,
  version TEXT NOT NULL,
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (kind, plugin, version, code),
  CHECK (severity IN ('info', 'warning', 'critical'))
);
