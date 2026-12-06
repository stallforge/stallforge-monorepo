---
title: Database slot
section: Slots
order: 60
---

# Database slot

A database provider handles connection checks, parameterized SQL queries, handle-based transactions, brokered plugin data operations, and plugin table creation. The `database` slot has mode `exclusive`: one active provider serves the store's commerce data. The shape is provisional until a second provider exists alongside the built-in PostgreSQL plugin, while the system store stays on SQLite. Field tables and plugin cases live in `packages/contracts/specs/slot-database.md`. For how multi-provider slots differ, see [Payment slot](payment.md).

The host supplies the connection descriptor on every call. A provider never echoes the connection descriptor or any database URL fragment in an output or error message. Every value crosses the SDK as plain data: `bigint` and `numeric` values as decimal strings, timestamps as UTC ISO strings, JSON parsed, and `bytea` as base64. Without a connection descriptor, a reference provider answers from memory (for example `ping` returns `ok: true` with `latency_ms: 0`).

## ping

Checks whether the database answers, or tests reachability when given a `connection` descriptor. Output is `{ ok, latency_ms }`. Errors: `unavailable`, `bad_input`.

## test_connection

Verifies a connection descriptor without storing it: reachability, server version, TLS verification mode (`verify-full`, `verify-ca-pinned`, `encrypted-unverified`, or `plain-local`), role checks, pooler detection, extensions, and whether the target is empty. An encrypted but unverified connection is rejected unless `acknowledge_unverified` is `true`. Output is `ok`, `ready_for_migration`, `checks`, and `facts`. Errors: `bad_input`, `unavailable`.

## query

Runs one parameterized SQL statement for the host (`mode`: `one`, `all`, or `run`), using `?` placeholders (`??` for a literal question mark). `one` returns the first row, `run` returns only `row_count`, and `all` fails with `payload_too_large` above 1000 rows. Errors: `bad_input`, `payload_too_large`, `forbidden`, `unavailable`, `internal_error`.

## begin

Opens a transaction on the selected role (`runtime` or `owner`) and optional scope (`tenant_id`, `store_id`), returning `{ tx }` as a transaction handle id. Errors: `bad_input`, `forbidden`, `unavailable`.

## tx_query

Runs one parameterized statement inside an open transaction handle `tx`, returning `{ rows, row_count }`. Errors: `bad_input`, `not_found`, `payload_too_large`, `conflict`, `unavailable`, `internal_error`.

## commit

Commits an open transaction `tx`. Committing an unknown or already finished handle fails with `not_found`. Output is `{ committed }`. Errors: `not_found`, `conflict`, `unavailable`.

## rollback

Rolls back an open transaction `tx`. Unlike `commit`, rolling back an unknown or finished handle succeeds with `{ rolled_back: false }`. Errors: `unavailable`.

## execute

Runs one of the eight brokered data operations (`get`, `list`, `insert`, `insert_if_absent`, `update`, `delete`, `batch`, `adjust`) for `plugin` under the host-supplied `scope` (`tenant_id`, `store_id`). Plugins never pass their own scope; the provider writes and filters tenant and store columns on every row. Errors: `bad_input`, `not_found`, `conflict`, `version_conflict`, `precondition_failed`, `payload_too_large`, `unavailable`, `internal_error`.

## migrate

Creates the declared tables of one `plugin` (with optional `row_level_security` enabled) and returns `{ applied }`, the count of newly created tables. `migrate` never drops or rewrites an existing table. Errors: `bad_input`, `forbidden`, `unavailable`.

## close

Releases every connection pool and open transaction held by the provider, returning `{ closed }`. Errors: `unavailable`.
