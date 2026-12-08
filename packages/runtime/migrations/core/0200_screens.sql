-- Editable admin screens: one draft per screen and immutable published versions.
CREATE TABLE screens (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  screen_key TEXT NOT NULL,
  title TEXT NOT NULL,
  draft_json TEXT NOT NULL,
  draft_revision INTEGER NOT NULL,
  draft_updated_at TEXT NOT NULL,
  draft_updated_by TEXT NOT NULL,
  draft_restored_from INTEGER,
  published_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  UNIQUE (tenant_id, store_id, screen_key)
);

CREATE TABLE screen_versions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  screen_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  tree_json TEXT NOT NULL,
  published_at TEXT NOT NULL,
  published_by TEXT NOT NULL,
  note TEXT,
  restored_from INTEGER,
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (screen_id) REFERENCES screens (id),
  UNIQUE (screen_id, version)
);

CREATE INDEX screens_store ON screens (tenant_id, store_id);
CREATE INDEX screen_versions_screen ON screen_versions (screen_id, version);
