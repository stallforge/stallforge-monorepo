-- Cutover ledger and boot connection tables for the SQLite-to-PostgreSQL switch.
CREATE TABLE IF NOT EXISTS cutover_ledger (
  migration_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  generation INTEGER,
  source_checksum TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (state IN ('preparing', 'pending', 'active'))
);

CREATE TABLE IF NOT EXISTS system_generation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL,
  migration_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS boot_connection (
  slot TEXT PRIMARY KEY,
  plugin TEXT NOT NULL,
  sealed TEXT NOT NULL,
  migration_id TEXT,
  updated_at TEXT NOT NULL,
  CHECK (slot IN ('active', 'candidate'))
);

CREATE TABLE IF NOT EXISTS boot_recovery (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
