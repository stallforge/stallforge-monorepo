---
"@stallforge/contracts": patch
"@stallforge/plugin-sdk": patch
"@stallforge/runtime": patch
---

- Add `crypto.password_hash` and `crypto.password_verify` under capability `crypto:use`, enforcing Argon2id-only new hashes, scrypt import verification with `needs_rehash`, NFKC password bounds, and exact-key validation.
- Fix `VoidInput` in `@stallforge/contracts` so `document_type` and `document_id` are required and `reason` is optional, matching the host `numbers.void` area.
