---
"@stallforge/contracts": minor
"@stallforge/runtime": minor
---

- New route `POST /api/batch/:plugin/:resource` runs up to 50 create, update or delete operations for one plugin resource, each as its own request through the route layer, and answers 200 or 207. It supports `atomic: false` only and needs an `Idempotency-Key`.
- A cached publishable route answers `Cache-Control: public, max-age=0, s-maxage=<ttl>` with a `Cache-Tag` for a 200 without credentials and `no-store` for every other answer. A handler `Vary` is now merged with the gate `Vary: Origin` instead of replaced, and an answer that varies on another request header is never stored. A route that varies on a request header must declare no `cache`.
- New event `cache.purge_requested` (route tags and the source event) is sent after a delivered event invalidates cached routes. New event `housekeeping.run` is sent once per store per interval so plugins can prune their own tables.
- Four new settings: `HOUSEKEEPING_OUTBOX_DAYS` (7), `HOUSEKEEPING_IDEMPOTENCY_DAYS` (7), `HOUSEKEEPING_SESSION_DAYS` (30) and `HOUSEKEEPING_RUN_MINUTES` (60). Staff and customer sessions are now kept 30 days after they expire, go idle or are revoked, and the idempotency purge covers every store.
