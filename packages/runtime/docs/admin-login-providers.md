# Admin login providers

Staff and admin sign-in uses the built-in email and password path by default. An exclusive login-provider plugin can replace that path for everyone except break-glass accounts. Customer sign-in is unchanged and stays with the customer-accounts plugin.

## Choosing a provider

1. Install and enable a plugin that claims the `login-provider` slot.
2. Link local identities to provider subjects (see below), or rely on verified-email auto-link.
3. Put at least one administrator email on the local-only list so that person can still use the built-in password path.
4. Call `PUT /api/auth/login-provider` with `{ "provider": "<plugin-name>", "confirm": true }` and an `Idempotency-Key`. The answer without `confirm: true` is `conflict` with `confirmation_required` and the warning counts (sessions that will end, members without a link).

`GET /api/auth/login-provider` (needs `security:write`) returns the active provider, eligible plugins, linked and unlinked member counts, and the warning text keys.

Choosing `provider: null` returns sign-in to the built-in path and always succeeds. A swap that would leave no identity with `security:write` able to sign in through the local-only list is refused with `no_local_admin`.

A confirmed swap bumps every identity's auth epoch and ends every open session. Disabling the active provider plugin clears the setting and bumps epochs the same way. The audit action is `auth.provider.changed`.

## Linking rules

A provider answer never assigns roles. The session uses the roles of the linked local identity only.

- An explicit link row maps `(provider, subject)` to one local identity.
- Auto-link runs only when the provider marks `email_verified: true` and exactly one active local identity has that email. The link is recorded with `linked_by: auto-verified-email`.
- An unverified email, zero matches, or more than one match answers `not_linked` (HTTP 403).

Manage links with `security:write`:

- `GET /api/auth/login-provider/links`
- `POST /api/auth/login-provider/links` with `{ identity_id, provider, subject }`
- `DELETE /api/auth/login-provider/links/:id`

A duplicate subject answers `conflict`. A link may not target another tenant.

## Local-only break-glass list

The core setting `auth.login_provider_local_only` holds a JSON array of emails. While a provider is active, those emails still use the built-in password path. Keep at least one security administrator on that list before you activate a provider.

## Provider outages

When a provider is active and the plugin is unavailable, sign-in answers `unavailable` (HTTP 503). The runtime does not fall back to the password path for ordinary members. That would turn an outage into a weaker sign-in.

## What a provider can and cannot see

The host calls `authenticate` with the method id and the credential fields from the sign-in request only. A provider never receives password hashes, vault secrets, or another member's data. The provider returns an outcome (`authenticated`, `rejected`, or `challenge`), a stable subject, optional email fields, and may set `mfa_satisfied` when it already completed a second factor. Local MFA still runs unless that flag is true.

## Password hash import

Operators migrating from another system can import recognised password hashes:

```sh
node src/main.mjs auth import --file ./users.json [--dry-run] [--json]
```

The file is a JSON array of `{ "email", "display_name", "hash" }`, at most 5 MB and 10 000 rows. Hashes are accepted only from the file (never as a command-line argument) so they stay out of shell history. The command never prints a hash.

Supported formats:

- PHC Argon2id
- PHC scrypt

bcrypt (`$2a$`, `$2b$`, `$2y$`) is refused with a clear message: Node has no built-in bcrypt verifier, and this runtime does not add a bcrypt dependency. Convert those hashes to Argon2id or scrypt PHC before import. Anything else is `unsupported_format`.

Imported identities are created with no roles. On the first successful built-in sign-in, the runtime verifies the old hash, stores a fresh Argon2id hash, and clears the old value in the same transaction. A failed verify changes nothing. A second sign-in uses the new hash only. If a role later requires MFA, or the member enrolls a factor, the challenge path still applies; import never bypasses MFA.
