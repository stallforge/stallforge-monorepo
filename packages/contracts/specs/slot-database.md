# Database slot contract (version 0.3.0, experimental)

A database provider: connection test, plain queries, transactions held as ids, the brokered data operations and table creation. Provisional until a second provider exists.

The slot has mode `exclusive`. Built-in default: SQLite for the system store; PostgreSQL plugin for commerce data.
This file is generated from `slot-shapes/database.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `ping` | Check that the database answers; with a connection, check that it can be reached. | `connection?: {"runtime_url":"string","owner_url?":"string","pooled":"bool","tls_mode":"enum:verify-full,verify-ca-pinned,encrypted-unverified,plain-local","ca_pem?":"text","acknowledge_unverified?":"bool","local?":"bool"}` | `ok: bool`, `latency_ms: int:0` | `unavailable`, `bad_input` |
| `test_connection` | Check a connection descriptor without storing it: reachability, version, TLS, roles, pooler, extensions and whether the target is empty. | `connection: {"runtime_url":"string","owner_url?":"string","pooled":"bool","tls_mode":"enum:verify-full,verify-ca-pinned,encrypted-unverified,plain-local","ca_pem?":"text","acknowledge_unverified?":"bool","local?":"bool"}` | `ok: bool`, `ready_for_migration: bool`, `checks: [{"id":"string","ok":"bool","message":"string","code?":"string\|null"}]`, `facts: {"server_version":"string\|null","server_major":"int\|null","pooled_detected":"bool\|null","tls_encrypted":"bool\|null","tls_verified":"bool\|null","tls_error_code":"string\|null","extensions":["string"],"target_empty":"bool\|null","runtime_role":"string\|null"}` | `bad_input`, `unavailable` |
| `query` | Run one parameterized statement for the host. Markers are ?, written ?? for a literal question mark. | `connection?: {"runtime_url":"string","owner_url?":"string","pooled":"bool","tls_mode":"enum:verify-full,verify-ca-pinned,encrypted-unverified,plain-local","ca_pem?":"text","acknowledge_unverified?":"bool","local?":"bool"}`, `role?: enum:runtime,owner`, `sql: text`, `params?: ["json"]`, `mode: enum:one,all,run`, `timeout_ms?: int:1:600000` | `rows: ["obj"]`, `row_count: int:0` | `bad_input`, `payload_too_large`, `forbidden`, `unavailable`, `internal_error` |
| `begin` | Open a transaction and return its handle. | `connection?: {"runtime_url":"string","owner_url?":"string","pooled":"bool","tls_mode":"enum:verify-full,verify-ca-pinned,encrypted-unverified,plain-local","ca_pem?":"text","acknowledge_unverified?":"bool","local?":"bool"}`, `role?: enum:runtime,owner`, `scope?: {"tenant_id":"string\|null","store_id":"string\|null"}`, `isolation?: enum:read_committed,repeatable_read,serializable`, `lock_timeout_ms?: int:0:600000`, `statement_timeout_ms?: int:0:600000` | `tx: id` | `bad_input`, `forbidden`, `unavailable` |
| `tx_query` | Run one parameterized statement inside an open transaction. | `tx: id`, `sql: text`, `params?: ["json"]`, `mode: enum:one,all,run`, `timeout_ms?: int:1:600000` | `rows: ["obj"]`, `row_count: int:0` | `bad_input`, `not_found`, `payload_too_large`, `conflict`, `unavailable`, `internal_error` |
| `commit` | Commit an open transaction. An unknown handle fails with not_found. | `tx: id` | `committed: bool` | `not_found`, `conflict`, `unavailable` |
| `rollback` | Roll back an open transaction; false for an unknown or finished handle. | `tx: id` | `rolled_back: bool` | `unavailable` |
| `execute` | Run one data operation inside the scope the host chose. | `connection?: {"runtime_url":"string","owner_url?":"string","pooled":"bool","tls_mode":"enum:verify-full,verify-ca-pinned,encrypted-unverified,plain-local","ca_pem?":"text","acknowledge_unverified?":"bool","local?":"bool"}`, `scope: {"tenant_id":"string\|null","store_id":"string\|null"}`, `plugin: id`, `operation: enum:get,list,insert,insert_if_absent,update,delete,batch,adjust`, `input: obj` | `result: json` | `bad_input`, `not_found`, `conflict`, `version_conflict`, `precondition_failed`, `payload_too_large`, `unavailable`, `internal_error` |
| `migrate` | Create the declared tables of one plugin. | `connection?: {"runtime_url":"string","owner_url?":"string","pooled":"bool","tls_mode":"enum:verify-full,verify-ca-pinned,encrypted-unverified,plain-local","ca_pem?":"text","acknowledge_unverified?":"bool","local?":"bool"}`, `plugin: id`, `tables: ["obj"]`, `row_level_security?: bool`, `lock_timeout_ms?: int:0:600000`, `statement_timeout_ms?: int:0:600000` | `applied: int:0` | `bad_input`, `forbidden`, `unavailable` |
| `close` | Release every connection and open transaction the provider holds. | none | `closed: int:0` | `unavailable` |

## Examples

- `ping`: input `{}`, output `{"ok":true,"latency_ms":0}`
- `test_connection`: input `{"connection":{"runtime_url":"postgresql://app_runtime@db.invalid:5432/shop","pooled":false,"tls_mode":"verify-full"}}`, output `{"ok":true,"ready_for_migration":true,"checks":[{"id":"reachable","ok":true,"message":"the server answered","code":null}],"facts":{"server_version":"18.1","server_major":18,"pooled_detected":false,"tls_encrypted":true,"tls_verified":true,"tls_error_code":null,"extensions":[],"target_empty":true,"runtime_role":"app_runtime"}}`
- `query`: input `{"sql":"SELECT 1 AS one","mode":"one"}`, output `{"rows":[{"one":1}],"row_count":1}`
- `begin`: input `{"isolation":"read_committed"}`, output `{"tx":"tx-1"}`
- `tx_query`: input `{"tx":"tx-1","sql":"SELECT 1 AS one","mode":"one"}`, output `{"rows":[{"one":1}],"row_count":1}`
- `commit`: input `{"tx":"tx-1"}`, output `{"committed":true}`
- `rollback`: input `{"tx":"tx-1"}`, output `{"rolled_back":true}`
- `execute`: input `{"scope":{"tenant_id":"t1","store_id":"s1"},"plugin":"p-db","operation":"insert","input":{"table":"things","row":{"label":"a"}}}`, output `{"result":{"label":"a"}}`
- `migrate`: input `{"plugin":"p-db","tables":[{"name":"things","columns":[{"name":"label","type":"text"}]}]}`, output `{"applied":1}`
- `close`: input `{}`, output `{"closed":0}`

## Rules

- This shape is provisional until a second provider exists; the PostgreSQL provider is the first.
- execute carries one of the eight brokered data operations of the data API with the scope the host chose; a plugin never passes its own scope, and the provider adds tenant_id and store_id to every row it stores.
- migrate creates the declared tables of a plugin and returns how many were new; it never drops or rewrites a table.
- The host passes a connection descriptor on every call; the provider never echoes it, or any part of a database URL, in an output or an error message.
- A transaction is an id: begin returns it, tx_query, commit and rollback take it. Commit of an unknown or finished id fails with not_found; rollback of one answers false.
- Every value crossing the shape is plain data: bigint and numeric as decimal strings, timestamps as UTC ISO strings, json parsed, bytea as base64.
- query and tx_query markers are ?, written ?? for a literal question mark; one returns the first row only, run returns no rows and the affected count, and all over 1000 rows fails payload_too_large.
- Without a connection descriptor a reference provider answers from memory; ping then answers ok with a latency of 0.

## Plugin cases

- `insert-and-get`: A table is created, a row inserted and read back in the same scope.
- `an-unknown-row-is-not-found`: Reading a row that does not exist fails with not_found.
- `adjust-respects-its-guards`: A guarded adjust changes the row in one step; a guard that fails leaves the row alone and fails with precondition_failed.
- `query-reads-one-row`: A parameterless statement returns its first row.
- `a-transaction-can-be-rolled-back`: A transaction answers a statement and rolls back; the finished handle can no longer be committed.
- `a-transaction-can-be-committed`: A transaction commits; rolling back the finished handle answers false.
- `an-unverified-connection-needs-the-acknowledgement`: An encrypted but unverified connection is refused unless the descriptor acknowledges it.
- `test-connection-passes-for-a-working-database`: A working database answers the connection test as ok.
- `close-releases-what-it-holds`: Closing answers with a count and leaves nothing open.
- `ping`: The provider answers.
- `duplicate-event-dedupe-with-row-absent`: A batch with a row_absent precondition on a declared unique key inserts once; a second identical batch fails precondition_failed.
