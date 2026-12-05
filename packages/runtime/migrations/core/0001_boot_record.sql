-- The boot record: one row that says which database is active, the generation, and the state of a switch.
CREATE TABLE boot_record (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  connection_ref TEXT NOT NULL,
  generation BIGINT NOT NULL,
  state TEXT NOT NULL,
  migration_id TEXT,
  source_checksum TEXT,
  target_checksum TEXT,
  updated_at TEXT NOT NULL,
  CHECK (id = 1),
  CHECK (generation >= 1),
  CHECK (state IN ('active', 'migrating', 'retired'))
);
