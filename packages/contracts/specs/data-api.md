# Plugin data API (version 0.2.0, experimental)

A plugin reaches data only through brokered, declarative operations on the tables it declared in its manifest. There is no raw SQL, no connection, no callback, no stream and no open transaction. Rows, filters and results are plain data (see the SDK plain-data rules). The input shape of every operation is in `schemas/data-api.schema.json`, and `src/data-api/reference-store.mjs` is the in-memory reference.

## 1. Rows

Every row has the host columns `id` (time-ordered uuid assigned by the host), `version` (integer, starts at 1), `created_at` and `updated_at` (ISO timestamps). The host also keeps the tenant and store columns and never shows them. A plugin cannot choose an id, cannot write a host column and cannot pass a scope. Column types: `text`, `integer`, `bigint_string`, `boolean`, `timestamp_iso`, `json`, `money`. An integer column may declare `min` (a safe integer); counters, stock and balances should use `min: 0`, because without it an adjust with no `require` guard can go negative. Insert or update below `min` is `bad_input` with reason `out_of_range`; adjust below `min` is `precondition_failed` with reason `below_min`. Money and bigint values are strings of decimal digits, and the store enforces that: a JSON number in such a column is refused with `bad_input`.

## 2. Operations

| Operation               | Input                                                                                                           | Result                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `data.get`              | `table`, `id`, optional `fields`                                                                                | the row, or `not_found`                                                 |
| `data.list`             | `table`, optional `where`, `order_by`, `fields`, `limit` (1 to 200, default 50), `cursor`                       | `items` and `next_cursor` (a string, or null on the last page)          |
| `data.insert`           | `table`, `row`                                                                                                  | the stored row; `conflict` on a duplicate unique key                    |
| `data.insert_if_absent` | `table`, `row`, `key` (a declared unique key)                                                                   | `inserted` and the row; the existing row when it was already there      |
| `data.update`           | `table`, `id`, `patch`, `expected_version`                                                                      | the new row; `version_conflict` when the version differs                |
| `data.delete`           | `table`, `id`, optional `expected_version`                                                                      | `{ deleted: true }`                                                     |
| `data.adjust`           | `table`, `id`, optional `require` (up to 5 guards), optional `add` (up to 10 columns), optional `set`           | the new row (version plus one), or `not_found` or `precondition_failed` |
| `data.batch`            | `operations` (1 to 50 of insert, insert_if_absent, update, delete, adjust), optional `preconditions` (up to 20) | `results`, one per operation                                            |

`data.batch` is all or nothing. Preconditions are checked first: `row_exists` (table and id), `row_absent` (table and a declared unique key with its values) and `version_is` (table, id and version). A precondition that does not hold fails the whole batch with `precondition_failed` and the index of the precondition. A failing operation undoes the earlier ones and reports `batch_index`. A duplicate-event check and its state change are one batch: a `row_absent` precondition on the event id, an insert of the event, and the update.

`data.adjust` is a guarded atomic change of one row. Each guard in `require` is `{ field, op, value }` with `op` one of `eq`, `ne`, `gt`, `gte`, `lt`, `lte`; it compares one column with a constant, and the first guard that does not hold fails the call with `precondition_failed` (details `index`, `field`) and leaves the row untouched. `add` maps a column to a delta and works on `integer` columns (integer delta) and on `bigint_string` and `money` columns (integer or digit-string delta); the result of a bigint or money column must stay between 0 and 9223372036854775807, otherwise the call fails with `bad_input` and reason `out_of_range`. `set` is a patch of other columns as in `data.update`; a column cannot be in both `add` and `set` (`add_and_set`). At least one of `add` and `set` is required. Adding to a null column fails with `bad_input` and reason `null_column`; an unknown column, a non-numeric column and a bad delta fail with reasons `unknown_column`, `not_numeric` and `bad_delta`. A unique key clash through `set` is `conflict`. The guard, the change and the return of the new row are one step. `adjust` is also a batch operation (`op: "adjust"`) and follows the all-or-nothing rule of `data.batch`.

## 3. Lists

- **Cursor pagination.** `next_cursor` is an opaque string tied to the query that made it. A cursor from another query is `bad_cursor`.
- **Filters.** `where` maps a column to a value (equality) or to an object with `eq`, `ne`, `gt`, `gte`, `lt`, `lte` or `in` (up to 50 values). No other operator exists.
- **Sort.** `order_by` names one column and a direction. Ties are broken by `id`. Null sorts as the largest value.
- **Allow-list.** A column can be filtered or sorted only if it is part of a declared index or unique key, or is `id`. Otherwise the call fails with `filter_not_allowed` or `sort_not_allowed`.
- **Fields.** `fields` limits the columns returned; `id` is always returned.

## 4. Named host operations (shapes only)

Sensitive atomic work is a named, coarse operation that the host implements, never plugin SQL. Version 0 fixes the shapes; the implementations come with the stock and checkout work.

- `stock.reserve`: input `cart_id`, `lines` (each `variant_id` and `quantity`), `hold_seconds`; result `reservation_id`, `state`, `expires_at`; fails with `conflict` and the `variant_id` when stock is not enough. The host uses a guarded conditional update and orders its locks by variant id.
- `stock.release`: input `cart_id`; result the number of reservations released.
- `cart.complete`: input `cart_id`; idempotent and serialized by a lock on the cart; result `order_id` and `created`.

## 5. HTTP conventions for the public API

- Pagination: query parameters `limit` and `cursor`; responses carry `next_cursor`.
- Filters and sort: `filter[column]=value`, `filter[column][gt]=value`, `sort=column:asc`, `fields=a,b`. The same allow-list applies.
- Errors: `{ "error": { "code", "message", "details", "request_id" } }` with a code from `error-codes.json` and the HTTP status listed there.
- Version header and deprecation headers: `Api-Version`, `Deprecation` and `Sunset`, specified in `api-conventions.md`.
- Bulk operations: a `batch` route per resource with the envelope, the 50-operation limit and the partial-failure rule in `api-conventions.md`.
- Idempotency: see `idempotency.md`.
