-- Actors, roles, policies, assignments, API keys and the permission generation.
CREATE TABLE actors (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (actor_type IN ('staff', 'team', 'api-key', 'partner')),
  CHECK (status IN ('active', 'disabled'))
);

CREATE TABLE roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  is_system INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (name),
  CHECK (is_system IN (0, 1))
);

CREATE TABLE role_policies (
  role_id TEXT NOT NULL,
  policy TEXT NOT NULL,
  PRIMARY KEY (role_id, policy),
  FOREIGN KEY (role_id) REFERENCES roles (id)
);

CREATE TABLE policy_registry (
  policy TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  operation TEXT NOT NULL,
  owner TEXT NOT NULL,
  registered_at TEXT NOT NULL
);

CREATE TABLE assignments (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  tenant_id TEXT,
  store_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  UNIQUE (actor_id, role_id, scope_key),
  FOREIGN KEY (actor_id) REFERENCES actors (id),
  FOREIGN KEY (role_id) REFERENCES roles (id)
);

CREATE INDEX assignments_actor ON assignments (actor_id);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  tenant_id TEXT,
  store_id TEXT,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  FOREIGN KEY (id) REFERENCES actors (id)
);

CREATE TABLE rbac_state (
  id TEXT PRIMARY KEY,
  permissions_generation BIGINT NOT NULL
);
