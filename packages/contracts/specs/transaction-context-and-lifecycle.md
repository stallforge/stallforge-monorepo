# Transaction context and plugin lifecycle (version 0.1.0, experimental)

## 1. Transaction context

Every table the host owns or a plugin declares carries a tenant column and a store column. A plugin never declares them and never passes a scope.

- **Enforcement.** The host adds the tenant and store predicates to every statement the data layer builds. This application-layer predicate injection is the enforcement. Row-level security in the database is a backup that CI verifies, not the primary control.
- **Why.** Measured results: with row-level security alone, a rewritten context leaked 5,000 rows; through the data layer's operations 0 of 33 attacks leaked. Setting the context once per statement cost 212% more time, and setting it once per transaction cost 16% more, so the host sets the context once per database transaction, in one batched step, never per statement.
- **What the RPC transport does instead.** A plugin on the RPC transport never holds a transaction and has no callback. It sends one `data.batch` call. The host opens a transaction, sets the context once, applies the operations in order, and commits all of them or none of them. Preconditions in the batch are checked first in the same transaction. A plugin that needs a check and a write to be atomic puts the check in the batch as a precondition.
- **Sensitive atomic work.** Work that needs locking or conditional updates across rows is a named, coarse host operation, never plugin SQL. Version 0 fixes only the shapes (see `data-api.md`).

## 2. Plugin module and lifecycle

A plugin entry module has a default export `{ activate(ctx), dispose() }` and a named export `handlers`, an object that maps handler names to async functions called as `handler(input, ctx)`. A plugin with no `entry` in its manifest has no code and no lifecycle.

`ctx` holds `sdk` (the areas the manifest declared), `plugin` (`name` and `version`) and nothing else. It holds no process, file-system or network object.

States: `loaded`, `activating`, `active`, `disposing`, `disposed`, `failed`.

1. **Load.** The host reads and validates the manifest before any plugin code runs. A manifest that fails, or an `sdk` range that does not accept the running SDK, ends in `failed` and no code is imported.
2. **Activate.** The host claims the plugin's slots (a second claimant of an exclusive slot fails with `slot_conflict`), imports the entry, checks that every handler named in routes, webhooks and jobs is exported, then calls `activate(ctx)`. An error ends in `failed` and everything is detached.
3. **Routes.** After `activate` returns, the host binds the routes, webhooks and jobs the manifest declared to the exported handlers. This step runs no plugin code. Routes are enforced by the host with the declared policy; a route with no policy cannot exist.
4. **Dispose.** The host calls `dispose()` and waits for it. `dispose` must await closing everything the plugin opened: connections, sockets, streams and timers. The host waits `dispose_timeout_ms` (default 10,000) and then detaches the plugin anyway and reports `dispose_timeout`.

## 3. Timers and jobs

A plugin never calls `setInterval` or `setTimeout` for work that outlives one call. Scheduled work is declared in the manifest `jobs` list and the host owns the timer; a plugin can change a declared job's schedule only through the registrar path on its context, `ctx.sdk.jobs.register(id, schedule)`. The test kit fails a plugin that leaves a raw timer running after `dispose`. Handlers must be idempotent, because a job or event can be delivered more than once.

## 4. Restart recommended

Loaded plugin versions are never fully released: each loaded 256 KB bundle keeps about 2 MB resident and ES modules are never evicted. The host counts the plugin versions it has loaded since the last restart. The contract exposes `loaded_versions_since_restart` and `restart_recommended`, which becomes true at 10 versions, so the admin can show a "restart recommended" notice.

## 5. Errors

A handler that throws an error whose `code` is on the closed list in `error-codes.json` passes that code to the caller. Any other thrown value becomes `handler_failed`, with the original code kept in `details.plugin_code`.
