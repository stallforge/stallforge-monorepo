# Batch route, cache headers and housekeeping

- Status: draft
- Author: maintainers
- Date: 2026-12-07
- Affects: public API, event catalog, runtime settings

## Summary

Three runtime additions that share one review.

1. A generic batch route, `POST /api/batch/:plugin/:resource`, that runs up to 50 create, update or delete operations for one plugin resource. Each operation runs as its own request through the normal route layer.
2. Explicit response headers for cached storefront routes: a per-request `Cache-Control`, a `Cache-Tag` and a merged `Vary`, plus a new `cache.purge_requested` event that a CDN plugin can act on.
3. Configurable retention for the host's operational tables, one set of defaults, and a new `housekeeping.run` event that lets each plugin prune its own tables.

No table, migration or dependency is added.

## Motivation

- Admin tools and integrations repeat the same plugin route many times. The API conventions already define a bulk envelope, but no route offers it, and 20 plugins repeating one dispatcher is worse than one host route. Plugins cannot import runtime code.
- The route layer already answers `no-store` unless a public route says otherwise, and a response cache already exists. What is missing is a public contract for the headers a cached answer carries, so a CDN can cache safely. Today the publishable gate's `Vary: Origin` overwrites a handler's own `Vary`, and the response cache ignores request headers, so an answer that varies on a header such as `Accept-Language` can be served to the wrong reader.
- Operational tables (outbox, processed events, idempotency keys, sessions, job ticks) grow without bound unless pruned. Retention is hard-coded and differs per table, the idempotency purge covers only the default store scope, and plugins have no host signal for pruning their own tables.

## Detailed design

### Part 1: Batch route

- Route: `POST /api/batch/:plugin/:resource`. Policy `{ authenticated: true }`. Idempotency `required`. `plugin` and `resource` are single path segments matching `^[a-z][a-z0-9-]{0,40}$`, so nested resources such as `customers/:id/addresses` are not batchable through this route.
- Request body: the existing `bulk_request` envelope of `specs/api-conventions.md`.
  - `operations`: 1 to 50 items. More than 50, an empty list or an unknown `op` answers `bad_input`.
  - Each item has `op` (`create`, `update` or `delete`), `id` (1 to 64 characters of `A-Za-z0-9_-`) and `body` (an object).
  - Shape rules: `create` takes a body and no id; `update` takes an id and a body; `delete` takes an id and no body. A violation answers `bad_input` with `details.index`.
  - `atomic`: this route supports `atomic: false` only. A request that omits `atomic` or sends `true` answers `bad_input` with `details.reason: 'atomic_unsupported'`. The contract default is `true`, so a caller must opt in explicitly. A resource may still ship its own `batch` route that supports `atomic: true`, as the convention says.
- Mapping of one operation to a request (the shape of the catalog, customers and pricing routes in `plugins/*/plugin.json`):
  - `create` becomes `POST /plugins/<plugin>/<resource>`
  - `update` becomes `PUT /plugins/<plugin>/<resource>/<id>`
  - `delete` becomes `DELETE /plugins/<plugin>/<resource>/<id>`
- Each operation is a full request through the same route layer that handles a direct request. The target route's own policy, schema check, rate limits and idempotency therefore all apply, and each operation is authorized by its own route policy. The batch route itself checks only that the caller is authenticated.
- Forwarded headers: `authorization`, `cookie`, `api-version`, `x-tenant-id` and `x-store-id`. Nothing else is forwarded. In particular no publishable key is forwarded, so a publishable route refuses the operation with 403. Each operation also gets `x-request-id` of `<request id>.<index>`.
- Denied prefixes: `/api/batch` and `/api/auth`. The target path is always built as `/plugins/<plugin>/<resource>[/<id>]`, so neither prefix can be reached; the rule is written here so a later change cannot widen the target.
- Idempotency: the outer `Idempotency-Key` is required (up to 200 characters) and covers the whole request, so repeating the request replays the stored result. Each operation carries the derived key `<key>:<index>`, so a retry after a partial crash replays the operations that already finished instead of applying them twice.
- Execution: operations run one at a time in request order. The route layer has no cross-route transaction, so a failed operation never rolls back an earlier one.
- Response: built by the reference function `summarizeBulk`. HTTP 200 when no operation failed and 207 when one or more failed. The body has `results` (one item per operation with `index`, `status` and `body` or `error`) and `summary` with `succeeded` and `failed`. A failed item carries an error envelope with a code from the closed list; a failed answer without an envelope gets `bad_input` (status below 500) or `internal_error`.

### Part 2: Cache headers and purge event

Header rule, decided per request after the handler runs and outside the response cache, so a cached body never fixes the headers of a later request:

| Route and answer                                                                                                                    | `Cache-Control`                             | `Cache-Tag`          | `Vary`                                        |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------- | --------------------------------------------- |
| Publishable GET with `cache`, status 200, no `Authorization` and no `Cookie` header, answer does not vary on another request header | `public, max-age=0, s-maxage=<ttl_seconds>` | `<plugin>:<handler>` | `Origin, X-Publishable-Key`                   |
| The same route, any other answer or request                                                                                         | `no-store`                                  | none                 | handler value merged with the gate's `Origin` |
| Publishable route with no `cache`                                                                                                   | `no-store` (layer default)                  | none                 | as above                                      |
| Any non-public route                                                                                                                | `no-store`, whatever the handler sets       | none                 | as above                                      |

- `max-age=0, s-maxage=<ttl>` makes browsers revalidate. Purge events reach CDNs and not browsers, so a browser max-age could show stale prices after a purge.
- `Cache-Tag` is not a standard header (some CDNs use `Surrogate-Key`). The host sends `cache-tag` and puts the same tags in the purge event; a CDN plugin maps them to its own header and purge call.
- Vary merge: the layer unions the handler's `Vary` with the gate's `Vary: Origin` (lower-cased tokens, first seen order). Before this change the gate's value replaced the handler's.
- Cache key rule: the response cache key ignores request headers other than `Authorization` and `Cookie` (it skips those requests). A route whose answer varies on any request header other than `Origin` and `X-Publishable-Key` therefore declares no `cache`. The host enforces this: it refuses to store, and refuses to mark public, an answer whose `Vary` names another header. Example: a route that answers by `Accept-Language`.
- Event `cache.purge_requested` (slot `null`, status `experimental`), payload `{ tags: string[1..50] (3 to 120 characters each), source_event: string (1 to 200 characters) }`, no additional properties.
  - When a delivered event invalidates cached routes (the route lists it in `invalidated_by`), the host appends `cache.purge_requested` for that store scope, after the source event was delivered without failure, so the data is committed. It carries the route tags and the source event name.
  - Delivering `cache.purge_requested` announces nothing, and the platform scope announces nothing.
  - A CDN plugin lists the event in `events.subscribes` and subscribes with `events.on`. The payload holds route tags and an event name only, no entity data.
- Unchanged: the local response cache still clears when the event is emitted, before the emitting transaction commits, so a request in that window can refill the cache with old data until the time to live ends. Moving the local clear to delivery time is a separate change.

### Part 3: Housekeeping

- The host's housekeeping object prunes only operational tables: event outbox, processed events, idempotency keys, staff sessions, customer sessions, inbound events, job ticks and cache invalidations. It never reads or deletes plugin tables, the audit log, identities or settings.
- Runtime settings (environment settings read at boot; a change needs a restart), one set of defaults:

| Setting                         | Default | Meaning                                                                                                                  |
| ------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `HOUSEKEEPING_OUTBOX_DAYS`      | 7       | Delete outbox rows with status done and processed-event records older than this. Pending and dead rows are never pruned. |
| `HOUSEKEEPING_IDEMPOTENCY_DAYS` | 7       | Delete idempotency rows this long after completion.                                                                      |
| `HOUSEKEEPING_SESSION_DAYS`     | 30      | Delete sessions this long after they expired, went idle or were revoked.                                                 |
| `HOUSEKEEPING_RUN_MINUTES`      | 60      | Interval of the `housekeeping.run` event.                                                                                |

Each is an integer: days 1 to 365, minutes 5 to 1440.

- Idempotency: the replay window stays 24 hours (idempotency spec rule 8). The 7 days only decide when a completed row is deleted; the row is dead weight after 24 hours and is kept for inspection. The purge now walks every active store scope instead of only the default one.
- Event `housekeeping.run` (slot `null`, status `experimental`), payload `{ at: string (20 to 40 characters) }`, no additional properties. The host appends it once per active store scope per interval (never for the platform scope) and, on PostgreSQL, only the process that wins the job tick does so. A plugin lists the event in `events.subscribes`, subscribes with `events.on('housekeeping.run', ...)`, and prunes only its own tables. A handler is idempotent. Plugins keep their own retention settings (for example 30 days for webhook delivery rows and notification outbox rows).
- Not housekeeping: the audit log has its own retention setting (`AUDIT_RETENTION_DAYS`), and the staff auth outbox and token tables are not changed.
- Closed list: a test fixes the set of housekeeping function names, and a survival test seeds old audit, identity and settings rows and proves every housekeeping function leaves them, so a function that touches business data forces a reviewed edit.

### Files that change

- `packages/contracts/event-catalog.json` (two entries), `public-surface.json` (regenerated hash), `CHANGELOG.md`.
- `packages/runtime`: a new batch route module and a `vary` helper; the route layer, loader, response cache, kernel services and assembly, config list, idempotency store and staff session store.
- Docs: `docs/api.md`, `docs/caching.md`, `packages/runtime/docs/configuration.md`, `packages/runtime/docs/worker.md`.

## Breaking change

No. Additive before the first public release: one new route, two experimental events, four optional settings with defaults, and header behavior on routes that already declare `cache`. Two behaviors do change for existing code and are called out in the migration notes: the `Vary` merge, and the refusal to store a header-varying answer.

## Migration notes

- Plugin authors: a cached publishable route whose answer varies on a request header must drop its `cache` declaration. A handler's own `Vary` value now survives the publishable gate instead of being replaced by `Origin`.
- CDN plugin authors: subscribe to `cache.purge_requested` and map `tags` to your own header and purge API. Read `Cache-Tag` from responses.
- Plugin authors with their own tables: subscribe to `housekeeping.run` to prune them; the host never will.
- Operators: four optional environment settings (see the table). Defaults apply when unset. Idempotency replay is still 24 hours.
- Integrators: use `POST /api/batch/:plugin/:resource` with `atomic: false` and an `Idempotency-Key`. Expect 207 when any operation fails.

## Alternatives

1. A `batch` route in every plugin. Rejected: 20 plugins would repeat one dispatcher, and plugins cannot import runtime code. A plugin can still ship an atomic one.
2. A transaction across routes so `atomic: true` works in the generic route. Rejected: the route layer has no such primitive.
3. Up to 100 operations and a `resource` field in the body. Rejected: the API conventions contract says 50 and takes the resource from the path.
4. A browser `max-age` on cached answers. Rejected for now: purge events reach CDNs and not browsers.
5. Admin-editable database settings for retention. Rejected for now: no runtime reader for such settings exists, and every other setting is an environment setting.
6. Making the replay window 7 days to match the idempotency retention. Rejected here: it changes the idempotency contract and needs its own RFC.
7. The host pruning plugin tables itself. Rejected: it would read and delete data it does not own.

## Discussion period

Draft recorded 2026-12-07. The 14-day public discussion window for breaking changes does not apply (no breaking change). Owner decision and date: pending.

Questions for the owner:

1. Batch: confirm `atomic: false` only, 50 operations, single-segment resources and the forwarded header list.
2. Idempotency retention: keep the 24 hour replay window and delete completed rows after 7 days (recommended), or change the contract to a 7 day replay window.
3. Cache headers: `max-age=0, s-maxage` and the non-standard `Cache-Tag` name, or a browser max-age or `Surrogate-Key`.
4. Settings: environment settings that need a restart (recommended), or admin-editable settings that need a new runtime reader.
5. Customer session retention: pass the 30 day window to the customer session purge, or keep its shorter window.
6. Anonymous cart pruning (30 days idle) must live in the cart plugin through `housekeeping.run`: add a task to a plugin plan, or accept that this clause slips.
7. Local response cache clears at emit time, before commit: leave as is (recommended) or move to delivery time in a separate change.
