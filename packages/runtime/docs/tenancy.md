# Tenancy and scope

Every commerce row carries a tenant and a store. The host picks the scope for a call; the data API and the database plugin inject the predicates. Plugins never send SQL and never choose another scope.

## Scope pair

- Host shape: `{ tenant, store }`.
- Slot shape: `{ tenant_id, store_id }` via `toSlotScope`.
- Both null become the platform scope (`platform` / `platform`).
- A tenant with a null store becomes the tenant-wide store `-`.
- A store without a tenant is refused (`bad_scope`).

`runScoped(store, scope, fn)` opens one transaction whose session carries the scope so row-level security can read it.

## Defaults and mode

After the commerce start step, `ensureDefaultScope` creates one default tenant and one default store and records `store.time_zone`. `createScopeResolver` supplies the current scope to the host. The setting `tenancy.mode` (owner `core`, platform scope) defaults to `1`. Modes `2`–`4` and extra tenants or stores are refused unless a test unlock is active with `NODE_ENV=test`.

## Row-level security backup

On PostgreSQL, `apply_scope_policies()` enables and forces RLS with policy `scope_isolation` on every table that has both `tenant_id` and `store_id` as `TEXT NOT NULL`. The policy is fail-closed when no context is set. The owner role is also bound, so cutover copies must use `runScoped` per scope group.

`grant_runtime_role(name)` gives the runtime role data rights and no DDL, and skips the migration ledger. New tables created by the owner later get rights through default privileges.

Turn the backup off for a backend with `rowLevelSecurity: false` on `createPostgresDataBackend` (a setting is added when cutover wires it).

## Checks and gaps

`npm run check:scope` fails a new core table that is neither scoped nor listed in `tools/scope-tables.json` with a reason of at least ten characters.

Accepted gaps for this release: host cutover wiring of the active backend and grants; SQLite plugin tables keep `scope_key`; metadata writers arrive with commerce plugins; grants run after migrate in the cutover plan.
