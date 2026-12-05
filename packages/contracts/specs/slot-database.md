# Database slot contract (version 0.2.0, experimental)

A database provider that runs the seven brokered data operations for plugins. Provisional: the PostgreSQL provider work may revise it.

The slot has mode `exclusive`. Built-in default: SQLite for the system store; PostgreSQL plugin for commerce data.
This file is generated from `slot-shapes/database.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `ping` | Check that the database answers. | none | `ok: bool`, `latency_ms: int:0` | `unavailable` |
| `migrate` | Create the declared tables of one plugin. | `plugin: id`, `tables: ["obj"]` | `applied: int:0` | `bad_input`, `unavailable` |
| `execute` | Run one data operation inside the scope the host chose. | `scope: {"tenant_id":"string\|null","store_id":"string\|null"}`, `plugin: id`, `operation: enum:get,list,insert,insert_if_absent,update,delete,batch`, `input: obj` | `result: json` | `bad_input`, `not_found`, `conflict`, `version_conflict`, `precondition_failed`, `unavailable` |

## Examples

- `ping`: input `{}`, output `{"ok":true}`
- `migrate`: input `{"plugin":"p-db","tables":[{"name":"things","columns":[{"name":"label","type":"text"}]}]}`, output `{"applied":1}`
- `execute`: input `{"scope":{"tenant_id":"t1","store_id":"s1"},"plugin":"p-db","operation":"insert","input":{"table":"things","row":{"label":"a"}}}`, output `{"result":{"label":"a"}}`

## Rules

- This shape is provisional: the PostgreSQL provider work may change it in a later version.
- execute carries one of the seven brokered data operations of the data API with the scope the host chose; a plugin never passes its own scope, and the provider adds tenant_id and store_id to every row it stores.
- migrate creates the declared tables of a plugin and returns how many were new; it never drops or rewrites a table.

## Plugin cases

- `insert-and-get`: A table is created, a row inserted and read back in the same scope.
- `an-unknown-row-is-not-found`: Reading a row that does not exist fails with not_found.
- `ping`: The provider answers.
