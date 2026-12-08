# Admin two-step verification

Staff and admin accounts can enroll an authenticator app (time-based one-time codes) and keep single-use recovery codes. Customer sign-in is unchanged.

## Enrollment

1. Sign in with email and password.
2. Call `POST /api/mfa/totp/begin`. The answer includes a base32 secret and an `otpauth` URI for authenticator apps (SHA-1, 6 digits, 30 second step).
3. Confirm with `POST /api/mfa/totp/confirm` and a current code. The answer includes ten recovery codes shown once. Store them offline.
4. `GET /api/mfa` reports enrollment status and how many recovery codes remain unused.

## Sign-in shapes

- **No MFA enrolled:** `POST /api/auth/sign-in` returns a normal session (cookie or bearer), same as before.
- **MFA enrolled:** the password step returns `{ mfa_required: true, challenge, expires_at, methods: ["totp", "recovery"] }` and does not create a session. Complete with `POST /api/auth/mfa/verify` using the challenge and either `code` or `recovery_code`. The verify answer matches the normal sign-in shape for the chosen `mode`.
- **A held role requires MFA and none is set up:** sign-in returns a normal-looking session with `mfa.enroll_required: true`. That session is limited until enrollment finishes.

Cookie and bearer modes behave the same for challenges, limited sessions, and full sessions.

## Recovery codes

Codes look like `xxxxx-xxxxx` (no look-alike characters). They are stored only as hashes. Listing never returns a clear code. `POST /api/mfa/recovery-codes/regenerate` needs a valid current authenticator or recovery code and replaces all previous codes. A recovery code works once at the verify step.

## Role requirement

`PUT /api/roles/:id/require-mfa` with `{ "required": true }` (permission `security:write`) marks a role as requiring MFA. Role list and detail answers include `require_mfa`. The users list includes `mfa: { enrolled, required, state }` where `state` is `on`, `off`, or `required_not_set_up`.

`DELETE /api/mfa/totp` removes the factor when a valid code is supplied, and is refused with `mfa_required_by_role` when any held role still requires MFA.

Changing a role flag does not end an existing full session; the next sign-in applies the enrollment path when needed.

## Limited enrollment session

An enroll-scoped session may only call:

- `POST /api/mfa/totp/begin`
- `POST /api/mfa/totp/confirm`
- `GET /api/mfa`
- `GET /api/auth/session`
- `GET /api/admin/session`
- `POST /api/auth/sign-out`
- `GET /api/admin/probe`

Any other route answers 403 before route policy runs. Confirming enrollment upgrades the same session to full access (`session_upgraded: true`).

## Lockout and replay

- Five wrong codes on one challenge consume it.
- Ten wrong codes in fifteen minutes for one account lock verification for fifteen minutes; the answer carries how long to wait.
- A time step already accepted cannot be reused.
- Failed answers never say whether the challenge or the code was wrong.

## Locked-out administrator recovery

HTTP has no MFA reset for a locked-out administrator. Recovery is a command-line task described with the other security operations docs (reset MFA for an identity after proving host access).

## Crypto

All verification uses Node's built-in `crypto` (HMAC-SHA1 for codes, timing-safe comparison, SHA-256 for recovery hashes and challenge tokens). Secrets live in the vault under owner `core`. No extra npm dependency is added for MFA.
