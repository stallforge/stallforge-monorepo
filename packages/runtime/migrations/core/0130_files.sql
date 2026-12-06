-- Stored files. The bytes live with the file-storage provider; the row holds the sniffed type, size and digest.
CREATE TABLE files (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  provider TEXT NOT NULL,
  storage_ref TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (size >= 0),
  CHECK (length(sha256) = 64),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

CREATE INDEX files_store ON files (tenant_id, store_id, created_at);
