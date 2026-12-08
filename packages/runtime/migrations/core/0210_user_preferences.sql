-- Per-identity admin preferences (language, theme, density, shortcuts).
CREATE TABLE user_preferences (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  identity_id TEXT NOT NULL,
  locale TEXT,
  theme TEXT NOT NULL,
  density TEXT NOT NULL,
  shortcuts INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (identity_id) REFERENCES identities (id),
  UNIQUE (tenant_id, store_id, identity_id),
  CHECK (theme IN ('system', 'light', 'dark')),
  CHECK (density IN ('comfortable', 'compact')),
  CHECK (shortcuts IN (0, 1))
);

CREATE INDEX user_preferences_identity ON user_preferences (tenant_id, store_id, identity_id);
