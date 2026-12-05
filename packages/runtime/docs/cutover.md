# Moving the system store to PostgreSQL

A cutover copies every core table from the SQLite system store into an empty PostgreSQL database, verifies counts and digests, then flips the boot record so the next write goes to PostgreSQL. The same process keeps answering on the same socket; only the store behind it changes.

## Steps

1. Precheck the SQLite boot record and refuse when plugin SQLite tables already hold rows.
2. Open the target through the active database plugin, migrate core (and Postgres) schema, and seal the connection descriptor in the boot connection row.
3. Hold the write gate for `cutover`. Every store write — plugins, host data, sessions, audit — is refused for this hold only.
4. Drain in-flight work, copy tables in chunks (scoped tables under `runScoped`), and verify per-table digests.
5. Mark the target `pending`, flip the boot record to PostgreSQL in one SQLite transaction, promote the sealed connection, and retire the SQLite file for core writes.
6. Activate: retarget the active store and data backend, ensure the default tenant and store, move the stage to `commerce`, and swap the application without a restart.

## Kill points and outcomes

Forced failures before the flip always leave SQLite authoritative and drop the unfinished target. A crash after the flip and before marker promotion is rolled forward on the next boot. The crash matrix covers copy, verify, flip and activation; exactly one database is writable afterwards.

## Why the hold refuses writes at store level

Route-level gates still let plugin timers, host data writes and background jobs through. The gated store calls `gate.assertWritable('cutover')` on every `exec` / `run`, so nothing races the copy. Swap and maintenance stays route-level because those flows must still write.

## Rollback rule

Before the flip, every failure rolls back: drop target tables that belong to this migration id, restore the boot record to `active` on SQLite, and drop the candidate connection. After the flip there is no automatic way back; compensate only logs.

## Dry run

`dryRun: true` copies and verifies, then throws an internal sentinel so the engine rolls back exactly as a mid-copy failure would. The operator sees `ok: true` with `dry_run: true` and the instance stays on SQLite.

## After a successful flip

The process keeps serving on PostgreSQL without a restart. Audit entries for cutover use outcomes `success` or `failure` (not a free-form status). The owner-side target handle is left open until process shutdown: closing it would call the plugin’s process-wide `close` and drop the live runtime pools. Tests that drop the scratch database must stop the kernel first so soft `DROP DATABASE` can succeed without `FORCE`.

After a failed activation the process must be restarted; writes stay refused under a permanent `restart_required` hold until then.

## Not covered

- Plugin-facing inbound webhook dedupe is deferred until an SDK area exists; host and core code dedupe with the inbound claim, plugins with `insert_if_absent`.
- Master-key rotation does not re-seal the boot connection row; keep the previous key configured.
- SQLite plugin tables (`p_` prefix) are refused when non-empty; they are not copied.
