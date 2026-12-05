# Outbox and providers

## Emit forms

`events.emit(source, name, payload)` fans out in process when no outbox is configured.

With an outbox, `emit(..., { tx, scope, entity })` appends into `event_outbox`. When `tx` is given the row joins that transaction; without it the outbox opens its own scoped transaction. The return shape is `{ delivered: 0, queued: true, event_id }`.

## Claim rule

A relay claims pending rows that are due, not leased, and have no earlier unfinished version of the same entity. PostgreSQL adds `FOR UPDATE SKIP LOCKED`. Delivery is at least once; `processed_events` records each successful subscriber so retries skip them.

## Dead events and retention

After `maxAttempts` a row becomes `dead` and blocks later versions of that entity until `requeue`. Done rows older than `keepDoneMs` and processed rows older than `keepProcessedMs` are pruned.

## Provider defaults

- Queue: database-backed messages with visibility timeouts and dedupe keys.
- Lock: lease rows across transactions; `txLock` uses a transaction-level advisory lock on PostgreSQL only.
- Cache: in-process cache plus polled `cache_invalidations` so other processes drop the same keys. Every entry has a time limit.

## Job ticks

`tickLock` claims a `(job_key, tick)` row under an advisory lock so several processes run a scheduled job once per tick. A crash after claim and before completion leaves that tick consumed (at most once).

## Gaps

Plugin emits are not atomic with plugin data writes (no plugin transaction handle). Assemble wiring for the outbox, relay loop and `JOBS` mode belongs to later plans. Dead events intentionally block later versions. Tick claim is at most once.
