# Idempotency protocol (version 0.1.0, experimental)

A client that retries a mutating call must not create the thing twice. Every mutating API route (POST, PUT, PATCH, DELETE) that creates or changes something accepts the header `Idempotency-Key`. A route that does not accept it says so in its declaration.

## Rules

1. **Key.** The header value is 1 to 255 visible ASCII characters. A missing key on a route that needs one is refused with `idempotency_key_missing` (HTTP 400). A malformed key is `bad_input`.
2. **Scope.** An entry is found by the tuple (tenant, store, caller identity, route template) plus the key. The route template is the pattern (`POST /orders/:id/refunds`), not the concrete path. The same key from another tenant, store, caller or route is a different entry.
3. **Request hash.** The hash is SHA-256 (lowercase hex) of the canonical body: JSON with keys sorted, arrays in order, no spaces. A missing body hashes as `null`.
4. **States.** An entry is `in_flight` from the moment the first request starts, and `completed` when its response is stored.
5. **Same key, different hash.** Always `idempotency_key_reuse` (HTTP 422), in both states.
6. **Repeat while in flight.** HTTP 409 with code `idempotency_in_flight` and a `Retry-After` header in seconds. The client retries later with the same key.
7. **Repeat after completion.** The stored response (status, headers and body) is replayed unchanged with the header `Idempotent-Replayed: true`.
8. **TTL.** A completed entry lives 24 hours from completion. After that the key is free again.
9. **Stale in flight.** An `in_flight` entry older than five minutes counts as abandoned and the key is free again. The first request must never rely on holding a key longer than that.
10. **Server errors.** A response with a status of 500 or more is not stored and the key is released, so the client can retry.
11. **Outbound calls.** A host operation that calls a provider (for example a refund) passes its own idempotency key to the provider, derived from the caller's key, so a retry never charges twice. A plugin receives the key it must use as `refund_key` or a similar field in its input.

## Reference

`src/idempotency/reference.mjs` is the in-memory reference of these rules. The real store lives in the commerce database, in the same transaction as the change it protects.
