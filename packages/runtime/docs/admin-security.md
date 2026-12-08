# Admin security

Own sessions, the optional admin address allow-list, and shell recovery when MFA or the allow-list locks everyone out. Alternative staff login providers, identity linking, and password-hash import are covered in [admin-login-providers.md](admin-login-providers.md).

## Your sessions

Signed-in staff and partners can manage their own sessions:

- `GET /api/auth/sessions` lists live sessions (address, short device text, created, last seen, which one is current). Answers never include a token, a hash, or the raw user-agent string.
- `DELETE /api/auth/sessions/:id` ends one of your sessions. Another user's session id answers `not_found`.
- `POST /api/auth/sessions/revoke-others` ends every other live session and returns how many were revoked.

An administrator with `actor:write` can end all sessions of one user with `DELETE /api/users/:id/sessions`.

## Restrict the admin to chosen addresses

The optional allow-list is the core setting `security.admin_ip_allowlist`. Empty means no enforcement (the default). At most 50 entries: IPv4, IPv6, or CIDR ranges. Host names, schemes, and ports are refused.

It applies only to staff and partner sign-in and to every request that carries a staff or partner session. API keys and customer sessions are not checked. Probe and sign-in still answer so the admin can show a refusal screen.

The address comes from the trusted-proxy aware resolver used for the rest of the runtime (`<PREFIX>_TRUSTED_PROXIES` and related settings; see [configuration.md](configuration.md)). Routes never read `x-forwarded-for` themselves.

Manage the list with `security:write`:

- `GET /api/security/ip-allowlist` returns `{ entries, your_address, enforced }`
- `PUT /api/security/ip-allowlist` with `{ "entries": [...] }`

A save that does not include your current address is refused with `precondition_failed`, so you cannot lock yourself out by mistake. Changes take effect within about one second on the same process. Audits record only the old and new entry counts, never the addresses.

The fixed refusal text for every blocked address is: "Your address is not allowed to use the admin." The API reason field is `ip_not_allowed`.

## Recover a locked-out administrator

These commands work on the data folder with no server running. They need shell access to that folder and are audited as the system actor `command-line`.

```sh
node src/main.mjs security mfa-reset <email>
node src/main.mjs security ip-allowlist-clear
node src/main.mjs security unlock <email>
node src/main.mjs security sessions-revoke <email>
```

### security mfa-reset

Removes the user's MFA factor, secret, and recovery codes, bumps the auth epoch (which ends every session), and audits `security.mfa_reset`. Use when an administrator loses their authenticator or recovery codes. If a role still requires two-step verification, the user must enroll again on the next sign-in.

### security ip-allowlist-clear

Empties the admin address allow-list so every address may reach the admin again. Use when a wrong list locks everyone out.

### security unlock

Clears sign-in lock counters for the account. Use after too many failed password attempts.

### security sessions-revoke

Ends every live session for the account. Use when a device or token must be invalidated without changing MFA or the allow-list.

## Warning

These recovery verbs bypass the HTTP layer. Only people with shell access to the data folder can run them. Every successful verb writes an audit row with actor `command-line`.
