-- Links a local identity to a subject at an external login provider.
CREATE TABLE IF NOT EXISTS identity_links (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email_at_link TEXT,
  linked_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, store_id, provider, subject)
);

CREATE INDEX IF NOT EXISTS identity_links_identity ON identity_links (identity_id);
