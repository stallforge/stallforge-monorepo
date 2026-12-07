---
"@stallforge/contracts": patch
"@stallforge/plugin-sdk": patch
"@stallforge/runtime": patch
---

- Add `crypto.password_hash` and `crypto.password_verify` under capability `crypto:use`, enforcing Argon2id-only new hashes, scrypt import verification with `needs_rehash`, NFKC password bounds, and exact-key validation.
- Fix `VoidInput` in `@stallforge/contracts` so `document_type` and `document_id` are required and `reason` is optional, matching the host `numbers.void` area.
- Add manifest capability `sessions:customer`, runtime customer session storage (`customer_sessions`), and `sessions.issue_customer` / `sessions.revoke_customer` SDK methods for store-scoped `sf_sid` `SameSite=Lax` cookies.
- Add manifest route policy `customer`, route `credentials` boolean flag, `idempotency: "none"` for mutating routes, and normalized `request.actor` on plugin route requests.
