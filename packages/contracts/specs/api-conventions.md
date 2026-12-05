# API conventions: version header, deprecation headers, bulk operations (version 0.1.0, experimental)

The schemas are in `schemas/api-conventions.schema.json` and the reference functions are in `src/api/conventions.mjs`.

## Version header

- The client may send the header `Api-Version` with a non-negative integer written without leading zeros (for example `0`). Without the header the server uses the newest version it supports.
- Every response carries `Api-Version` with the version that was served.
- A version the server does not support, or a malformed value, is refused with the error code `bad_input` (HTTP 400) and the supported versions in `details.supported`.

## Deprecation headers

A version that is on its way out is still served. Its responses carry `Deprecation: true` and `Sunset` with the removal date as an HTTP date (for example `Sun, 06 Nov 1994 08:49:37 GMT`). The deprecation is announced in the changelog at least one release before the removal date.

## Bulk operations

A resource that offers bulk work has a `batch` route with this envelope.

- Request: `operations`, a list of 1 to 50 items, each with `op` (`create`, `update` or `delete`), an `id` (required for update and delete) and a `body` (required for create and update); and `atomic`, a boolean that defaults to true. The `Idempotency-Key` header covers the whole request.
- Success response: `results`, one item per operation in the same order. Each item has `index`, `status` and, for a success, an optional `body`.
- **Partial-failure rule, atomic true (default):** all or nothing. If any operation fails nothing is applied. The response has the HTTP status of the first failing operation and one error envelope whose `details.index` names it. There are no per-item results.
- **Partial-failure rule, atomic false:** the operations are independent. The response is HTTP 207 when at least one failed and 200 when none failed. It has a result for every operation (a failed item has `error`, with a code from the closed list, instead of `body`) and a `summary` with the counts `succeeded` and `failed`.
- More than 50 operations, an empty list or an unknown `op` is refused with `bad_input`.
