# Search slot contract (version 0.2.0, experimental)

A search index over documents of plain text, with whole-word matching and paging.

The slot has mode `exclusive`. Built-in default: none.
This file is generated from `slot-shapes/search.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `index` | Add or replace documents in an index. | `index: id`, `documents: [{"id":"id","text":"text","attributes?":"obj"}]` | `indexed: int:0` | `bad_input`, `payload_too_large` |
| `remove` | Remove documents by id. | `index: id`, `ids: ["id"]` | `removed: int:0` | `bad_input` |
| `search` | Find documents that match a query. | `index: id`, `query: string`, `limit?: int:1:100`, `offset?: int:0` | `hits: [{"id":"id","score":"number"}]`, `total: int:0` | `bad_input`, `not_found` |

## Examples

- `index`: input `{"index":"idx","documents":[{"id":"d1","text":"red shirt"},{"id":"d2","text":"blue shirt"},{"id":"d3","text":"green hat"}]}`, output `{"indexed":3}`
- `remove`: input `{"index":"idx","ids":["d3"]}`, output `{"removed":1}`
- `search`: input `{"index":"idx","query":"shirt"}`, output `{"hits":[{"id":"d1"},{"id":"d2"}],"total":2}`

## Rules

- index adds or replaces documents by id and gives the same result when repeated with the same documents.
- search matches whole words case-insensitively, returns hits ordered by score descending and then by id ascending, and total counts all matches before limit and offset are applied.
- A query with no match returns no hits and total 0; searching an index that was never created fails with not_found.

## Plugin cases

- `index-search-remove`: Documents are found by word, paged, and gone after removal.
- `unknown-index`: An index that was never created is not found.
