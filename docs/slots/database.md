---
title: Database slot
section: Slots
order: 60
---

# Database Slot

A database provider handles connection checks, parameterized SQL queries, handle-based transactions, brokered plugin data operations, and plugin table creation. The `database` slot has exclusive mode because one active provider serves the store's commerce data. The shape stays provisional until a second provider exists alongside the built-in PostgreSQL plugin while the system store stays on SQLite. Field tables and plugin cases live in `packages/contracts/specs/slot-database.md`. See [Payment Slot](payment.md) for how multi-provider slots differ.

The host supplies the connection descriptor on every call, and a provider never echoes the descriptor or any database URL fragment in outputs or error messages. Every value crosses the SDK as plain data, with `bigint` and `numeric` values as decimal strings, timestamps as UTC ISO strings, JSON parsed, and `bytea` as base64. Without a connection descriptor, a reference provider answers from memory (for example `ping` returns `ok` `true` with `latency_ms` `0`).

## Check Connection With `ping`

`ping` checks whether the database answers or tests reachability when given a `connection` descriptor, returning `{ ok, latency_ms }` and failing with `unavailable` or `bad_input`.

## Verify a Connection With `test_connection`

`test_connection` checks reachability, server version, TLS verification mode (`verify-full`, `verify-ca-pinned`, `encrypted-unverified`, or `plain-local`), role permissions, pooler detection, extensions, and target emptiness without storing the descriptor. Encrypted unverified connections fail unless `acknowledge_unverified` is `true`. Outputs are `ok`, `ready_for_migration`, `checks`, and `facts`; failures return `bad_input` or `unavailable`.

## Run Parameterized SQL With `query`

`query` executes one parameterized SQL statement for the host (`one`, `all`, or `run` mode) using `?` placeholders (`??` for a literal question mark). `one` returns the first row, `run` returns only `row_count`, and `all` fails with `payload_too_large` above 1000 rows. Possible errors are `bad_input`, `payload_too_large`, `forbidden`, `unavailable`, and `internal_error`.

## Open a Transaction With `begin`

`begin` opens a transaction on the selected role (`runtime` or `owner`) and optional scope (`tenant_id`, `store_id`), returning `{ tx }` as a transaction handle id or failing with `bad_input`, `forbidden`, or `unavailable`.

## Query Inside a Transaction With `tx_query`

`tx_query` executes one parameterized statement inside an open transaction handle `tx`, returning `{ rows, row_count }`. Possible errors are `bad_input`, `not_found`, `payload_too_large`, `conflict`, `unavailable`, and `internal_error`.

## Commit a Transaction With `commit`

`commit` commits an open transaction `tx` and returns `{ committed }`, failing with `not_found`, `conflict`, or `unavailable` (committing an unknown or finished handle fails with `not_found`).

## Roll Back a Transaction With `rollback`

`rollback` rolls back an open transaction `tx` and can fail with `unavailable`. Rolling back an unknown or already finished handle succeeds with `rolled_back` `false`.

## Execute Scoped Data Calls With `execute`

`execute` runs one of eight brokered data operations (`get`, `list`, `insert`, `insert_if_absent`, `update`, `delete`, `batch`, `adjust`) for `plugin` under the host-supplied `scope` (`tenant_id`, `store_id`). Plugins never pass their own scope because the provider writes and filters tenant and store columns on every row. Possible errors are `bad_input`, `not_found`, `conflict`, `version_conflict`, `precondition_failed`, `payload_too_large`, `unavailable`, and `internal_error`.

## Migrate Plugin Tables With `migrate`

`migrate` creates the declared tables of one `plugin` (with optional `row_level_security` enabled) and returns `{ applied }` for newly created tables without dropping or rewriting existing tables. Possible errors are `bad_input`, `forbidden`, and `unavailable`.

## Close Pools and Transactions With `close`

`close` releases every connection pool and open transaction held by the provider, returning `{ closed }` or failing with `unavailable`.
