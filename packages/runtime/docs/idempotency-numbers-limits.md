# Idempotency, numbers and public limits

## Idempotency hook

Mutating routes declare `idempotency: 'required' | 'optional' | 'none'`. The route layer calls `idempotency.begin` with the key, method, path, actor and body hash. A stored first response is replayed with `idempotent-replayed: true`. Only `content-type`, `location` and `etag` headers are kept. Status 500 or higher, or a thrown handler, releases the key.

A crash after the handler committed and before `complete` leaves the key in flight for five minutes; money-critical steps need natural keys as well.

## Inbound events

`createInboundEvents().once(source, eventId)` claims an event id once per scope. Plugins reach it through `areas: { inbound }` with `inbound:use`: `sdk.inbound.once({ event_id })` claims under the source `plugin:<name>` (`src/host/inbound.mjs`), so plugin claims never meet the provider-named sources core code uses. Provider plugins keep their own `insert_if_absent` duplicate check as well.

## Number series

`define` creates a store-level or tenant-level series. `allocate` runs inside the caller's transaction so a rollback consumes nothing. Format uses prefix, optional year, padding and start. Issued rows are never deleted; void records a reason. Plugins reach allocate and void through `areas: { numbers }` with `numbers:use`. Nothing defines a series until admin or core code calls `define`.

## Public rate limit

Public non-health routes may pass through `publicLimit.check` before the body is read. Keys are tenant, store and client (plus a route id when `rateLimit` is set). Defaults are capacity 60 and 10 per second. The client address is the socket unless the socket is a trusted proxy, in which case the rightmost untrusted `X-Forwarded-For` hop is used.
