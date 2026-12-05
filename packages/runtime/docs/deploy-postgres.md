# Deploying PostgreSQL

Supported PostgreSQL versions are 16 and later. 18 is the reference; 19 runs in the nightly workflow.

## Roles

Create two roles and never use a superuser for the runtime:

- **owner** — applies migrations and owns tables
- **runtime** — day-to-day queries; no superuser, no bypass of row-level security, no create-database

The compose init script (`docker/postgres-init/10-roles.sh`) creates `app_owner` and `app_runtime` from secret files. The setup page asks for the URLs; no role name is hard-coded into the kernel.

## Compose profiles

```sh
node tools/compose-secrets.mjs
docker compose --profile postgres --profile pooler up --wait
```

- `postgres` — official PostgreSQL 18 image, health-checked with `pg_isready`, secrets only as files
- `pooler` — PgBouncer in transaction mode on the compose network
- `worker` — background worker (same data volume as the app)

The app does not read a password from the compose file. Put connection details through the setup page (or `DATABASE_CONNECTION_PATH` as an optional file mount).

## Pooled versus direct URL

Use the direct owner URL for migrations and cutover. Use a pooled runtime URL (PgBouncer transaction mode) for request traffic when a pooler is present. The worker must stay on the same host as the API when jobs are set to `worker`.

## TLS

Prefer `verify-full` with a CA. `plain-local` is for loopback and compose networks only. `encrypted-unverified` is warned by doctor.

## Cutover

There is no reverse migration after the switch from SQLite to PostgreSQL. Back up first. Doctor reports reachability, major version, role strength, generation match and image pin without printing a URL.
