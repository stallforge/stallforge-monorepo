# SDK password hashing and verification methods

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: SDK surface, crypto:use, type definitions

## Summary

Add two stable SDK methods, `crypto.password_hash` and `crypto.password_verify`, under the existing `crypto:use` capability so plugins can store and verify customer passwords using the runtime Argon2id implementation without importing `node:crypto` or duplicating key-derivation code. Every newly written hash uses Argon2id and refuses to fall back to a weaker algorithm when `crypto.argon2` is missing. `password_verify` still verifies imported scrypt hashes and flags them for rehash. This RFC also records a type-only fix to `VoidInput` in `types/numbers.d.ts`.

## Motivation

Plugins cannot import `node:crypto` and the SDK previously exposed only `hmac`, `sha256`, `random_bytes` and `compare`. Password storage requires a memory-hard key derivation function with bounded concurrency and safe constant-time verification against unreadable or missing hashes. Without host-provided password methods, a customer accounts plugin could not hash or verify passwords safely.

## Detailed design

### SDK surface and facade

Add two stable entries in `packages/plugin-sdk/src/surface.mjs` and map both to capability `crypto:use` in `packages/plugin-sdk/src/facade.mjs`:

- `crypto.password_hash(input: { password: string }): Promise<{ hash: string }>`
- `crypto.password_verify(input: { password: string; hash: string }): Promise<{ ok: boolean; needs_rehash: boolean }>`

Extend `CryptoArea` in `packages/plugin-sdk/types/sdk.d.ts` with matching signatures.

### Host crypto area

In `packages/runtime/src/host/areas.mjs`, `createCryptoArea({ secrets, passwords = { hash: hashPassword, verify: verifyPassword, argon2Available } })` wraps the runtime password module (`packages/runtime/src/crypto/password.mjs`):

- `password_hash`: checks exact keys `['password']` and string type (else `bad_input` with `details.reason: "bad_shape"`). Checks `passwords.argon2Available()` first; if false, throws `HostError('unavailable', ...)` without calling `hash` or writing any fallback scrypt hash. Calls `passwords.hash(input.password, { algorithm: 'argon2id' })`. Maps `PasswordPolicyError` (passwords outside 12 to 128 code points after NFKC normalization) to `bad_input` with `details.reason: "password_policy"`.
- `password_verify`: checks exact keys `['password', 'hash']` and string types (else `bad_input` with `details.reason: "bad_shape"`). Calls `passwords.verify(input.password, input.hash)` and returns `{ ok: verdict.ok, needs_rehash: verdict.needsRehash }`. Unreadable, empty, or malformed hashes, as well as passwords outside 1 to 1024 code points after NFKC, return `{ ok: false, needs_rehash: false }` without throwing after an equal-cost dummy derivation. Imported scrypt hashes return `{ ok: true, needs_rehash: true }` when Argon2id is available.
- Parallel derivations remain capped at 4 in-process via the password module limiter, with Argon2id defaults at 19456 KiB memory, 2 passes and 1 lane.
- Unknown method guard: before the `compare` branch, any method other than `compare` throws `HostError('unknown_method', ...)`.
- Plugins store the returned PHC hash string in their own tables; the host never persists customer passwords, adds no audit or log line inside the crypto area, and never echoes password or hash text in any error message.

### Fake host

`packages/plugin-sdk/src/host-fake.mjs` applies the same exact-key checks, unknown-method guard and NFKC code-point bounds (12 to 128 to hash, 1 to 1024 to verify), using `crypto.scryptSync` with `N = 1024` to produce `$fake-scrypt$<salt>$<tag>` hashes for fast test execution. The fake host never produces a hash a real host accepts.

### Numbers void type correction

`VoidInput` in `packages/contracts/types/numbers.d.ts` omitted `document_type` and `document_id` even though `packages/runtime/src/numbers/area.mjs` requires both (`1..200` character `document_id` and valid `document_type`), and marked `reason` required even though the host accepts an omitted `reason`. Updating `VoidInput` to require `series`, `document_type`, `document_id` and `number` and make `reason?: string` optional aligns the TypeScript contract with the host implementation while keeping the `numbers.void(input: VoidInput): Promise<VoidResult>` signature entry unchanged.

### Files

- `packages/contracts/rfc/0010-sdk-password-methods.md`
- `packages/contracts/types/numbers.d.ts`
- `packages/contracts/public-surface.json`
- `packages/plugin-sdk/src/surface.mjs`
- `packages/plugin-sdk/src/facade.mjs`
- `packages/plugin-sdk/src/host-fake.mjs`
- `packages/plugin-sdk/types/sdk.d.ts`
- `packages/plugin-sdk/fixtures/types/numbers-void.ts`
- `packages/runtime/src/host/areas.mjs`
- `packages/runtime/docs/host-areas.md`

## Breaking change

No. Both crypto methods are additive under `crypto:use`, and the `VoidInput` update corrects the TypeScript definition to match what the host numbers area already requires at runtime.

## Migration notes

Plugins storing passwords declare capability `crypto:use`, hash new passwords via `ctx.sdk.crypto.password_hash({ password })`, verify via `ctx.sdk.crypto.password_verify({ password, hash })`, and rehash on sign-in when `needs_rehash` is true. TypeScript callers of `sdk.numbers.void` pass `document_type` and `document_id` and may omit `reason`.

## Alternatives

1. A runtime-owned customer credential store: larger surface change that still requires new SDK methods to create and verify credentials.
2. An argon2 slot: no host-owned password slot exists and plugins would still need a built-in provider.
3. Hashing with `sha256` or `hmac`: rejected because password storage requires a memory-hard key derivation function.

## Discussion period

Accepted by the owner on 2026-12-07 ahead of the next public release; the 14-day public discussion window for breaking changes does not apply to additive pre-1.0 surface entries.
