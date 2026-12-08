-- One row per scheduled job attempt. Only the newest rows per job are kept (see the housekeeping pass).
CREATE TABLE job_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  plugin TEXT NOT NULL,
  job_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  code TEXT,
  message TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CHECK (status IN ('running', 'succeeded', 'failed', 'skipped'))
);
CREATE INDEX job_runs_job ON job_runs (tenant_id, store_id, plugin, job_id, started_at);
