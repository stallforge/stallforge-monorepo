---

title: Build an Admin Client
section: Guides
order: 45
---

# Build an Admin Client

This guide is for a developer who has never read the admin code and wants to write a client for the runtime's admin API: a command line tool, a mobile app, a dashboard of your own. Every example below is replayed against a real server by a test, so a request that works here works for you.

The admin that ships with the runtime uses only the routes in this guide. It has no private channel to the server.

## Find and Check the Server

Send `GET /api/admin/probe` first. It needs no sign-in and holds no data. The answer has exactly five keys. If your client sees a different set of keys, the address is not this server: stop and show the user a clear message instead of sending a password.

<!-- example: id=probe expect=200 keys=api_version,supported_versions,origin_allowed,setup_complete -->
```http
GET /api/admin/probe
```

`supported_versions` lists the API versions the server speaks. Pick one you understand and refuse the rest. `setup_complete` is false until someone creates the first administrator on the setup page. `origin_allowed` matters only for browsers (see Browsers and Other Origins below).

## Sign In

Ask for bearer mode and keep the token in memory or in storage your platform protects. Send it as `Authorization: Bearer <token>` on every later request.

<!-- example: id=sign-in expect=200 keys=token save=token:token -->
```http
POST /api/auth/sign-in
Content-Type: application/json

{"email": "{{owner_email}}", "password": "{{owner_password}}", "mode": "bearer"}
```

An account with two-step verification answers with `mfa_required` and a `challenge` instead of a `token`. Send the challenge and the 6-digit code to `POST /api/auth/mfa/verify` to receive the token. Enrolment, recovery codes and the roles that must use two steps are in [admin-mfa.md](admin-mfa.md).

The session answer tells your client who is signed in, what they may do and whether a second step is still pending.

<!-- example: id=session expect=200 keys=identity.id,permissions,roles,superuser,mfa.enrolled,mfa.limited -->
```http
GET /api/admin/session
Authorization: Bearer {{token}}
```

A session with `mfa.limited` set may call only the enrolment routes until the account finishes two-step setup. A 401 on any later call means the session ended: sign in again. The rules for sessions, the address allow-list and revoking sessions are in [admin-security.md](admin-security.md).

## Errors, Retries and Idempotency

Every failure has the same shape: an `error` object with a `code` from a closed list, a `message` for people and a `request_id` to quote when you report a problem. Branch on `code`, never on the message.

Every route that changes data needs an `Idempotency-Key` header: 1 to 255 visible ASCII characters, new for each intended change. Send the same key again to retry the same change: the server replays the stored answer and does nothing twice. Reusing a key with a different body is refused. Money is always an integer in minor units with a currency code.

## Navigation

The navigation answer lists what this account may open, grouped, and the contributions plugins add (home widgets, page actions and so on). Items the account cannot use are already removed, so draw exactly what you receive.

<!-- example: id=navigation expect=200 keys=version,groups,contributions -->
```http
GET /api/admin/navigation
Authorization: Bearer {{token}}
```

Each item has a `route`, a `title_key` you translate, an `order` and the `permission` it needs. A `screen` contribution names a screen you can fetch and draw (see Screens). The full shape is in [admin-session-navigation.md](admin-session-navigation.md).

## Roles, Users and Pagination

Lists use a cursor. Ask for a `limit`, read `next_after` from the answer and send it back as `after` for the next page. A `next_after` of null means the last page. The first request below asks for one user so you can see the cursor.

<!-- example: id=roles-list expect=200 keys=roles save=role_id:roles.0.id -->
```http
GET /api/roles
Authorization: Bearer {{token}}
```

<!-- example: id=users-page expect=200 keys=users,next_after -->
```http
GET /api/users?type=staff&limit=1
Authorization: Bearer {{token}}
```

Creating a user returns a one-time password once. Show it to the operator and never store it. A repeat of the same request with the same key answers without the password.

<!-- example: id=user-create expect=201 keys=user.id,one_time_password save=new_user:user.id -->
```http
POST /api/users
Authorization: Bearer {{token}}
Idempotency-Key: {{key}}
Content-Type: application/json

{"email": "guide-user@example.test", "display_name": "Guide User", "role_ids": ["{{role_id}}"]}
```

<!-- example: id=user-read expect=200 keys=id -->
```http
GET /api/users/{{new_user}}
Authorization: Bearer {{token}}
```

## Settings Forms

Settings are described, not hard-coded. List the groups, then read one group to get its JSON Schema, an optional layout hint, the stored values (secrets are flags only) and a `version`.

<!-- example: id=settings-groups expect=200 keys=groups -->
```http
GET /api/admin/settings-form
Authorization: Bearer {{token}}
```

<!-- example: id=settings-read expect=200 keys=owner,schema,values,version save=settings_version:version -->
```http
GET /api/admin/settings-form/core
Authorization: Bearer {{token}}
```

Validate before you save. The answer lists every problem with a path, so you can mark the fields.

<!-- example: id=settings-validate expect=200 keys=valid,errors -->
```http
POST /api/admin/settings-form/core/validate
Authorization: Bearer {{token}}
Content-Type: application/json

{"values": {}}
```

Save with the `version` you read. If someone else saved first, the server refuses with a conflict code and your client should reload before it saves again.

<!-- example: id=settings-save expect=200 keys=version -->
```http
PUT /api/admin/settings-form/core
Authorization: Bearer {{token}}
Idempotency-Key: {{key}}
Content-Type: application/json

{"values": {}, "expected_version": "{{settings_version}}"}
```

Details on field kinds, secrets and plugin actions are in [admin-settings-forms.md](admin-settings-forms.md).

## Screens

A plugin or an operator can describe a page as a JSON tree of known components. Read the published tree and draw it. Unknown components are never drawn.

<!-- example: id=screens-list expect=200 keys=screens -->
```http
GET /api/screens
Authorization: Bearer {{token}}
```

The editor routes (`PUT /api/screens/:key/draft`, `POST /api/screens/validate`) and the version history are in [admin-screens.md](admin-screens.md).

## Preferences and Translations

Preferences belong to the signed-in person: language, theme, density and the shortcut switch. Strings come in packs, one per plugin and language.

<!-- example: id=preferences expect=200 keys=default_locale,theme,density,shortcuts -->
```http
GET /api/admin/preferences
Authorization: Bearer {{token}}
```

<!-- example: id=locales expect=200 keys=default,plugins -->
```http
GET /api/admin/locales
Authorization: Bearer {{token}}
```

Fetch a pack with `GET /api/admin/translations/:plugin/:locale`. Placeholders look like `{name}`; plural keys end in `_one` and `_other`. See [admin-preferences-translations.md](admin-preferences-translations.md).

## Sessions

A signed-in person can list and end their own sessions.

<!-- example: id=sessions expect=200 keys=sessions -->
```http
GET /api/auth/sessions
Authorization: Bearer {{token}}
```

`DELETE /api/auth/sessions/:id` ends one of your own sessions and `POST /api/auth/sessions/revoke-others` ends all the others. An operator with the right permission ends another person's sessions with `DELETE /api/users/:id/sessions`.

## Plugin Modules

A plugin may ship a script that the browser admin loads on demand. A client that is not a browser can ignore modules. A browser client loads them only from the modules route, checks the `sha256` the server lists and passes the module the host object the admin documents. The module contract, the size cap and the isolation rules are in [admin-modules.md](admin-modules.md). Modules are not a sandbox.

## Browsers and Other Origins

A browser client served from another origin must be listed in the `<PREFIX>_ADMIN_ORIGINS` setting (exact match, no wildcard). The probe tells your client whether its origin is listed through `origin_allowed`. A different-site browser client signs in with bearer mode: the cookie the runtime's own admin may use is `SameSite=Strict` and never travels cross-site. A cookie-authenticated change from a listed origin must carry the `X-Admin-Request` header; a bearer request does not need it. [admin-hosting.md](admin-hosting.md) explains the content security policy and hosting modes.

## Where Each Permission Is Checked

The server checks permission on every request. Your client may hide a control the account cannot use, but hiding is never the check: a refused request answers `forbidden` with the same shape as any error. Permissions look like `setting:write`. The session answer lists the ones this account holds.

## Build a Minimal Client

This script uses only `fetch`. It checks the server, signs in, reads the session and the navigation, lists the settings groups and prints a summary. Run it with `node minimal-client.mjs <base-url> <email> <password>`.

<!-- walkthrough: run -->
```js
const [base, email, password] = process.argv.slice(2);

async function call(method, path, { token, body, key } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['idempotency-key'] = key;
  const answer = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await answer.json().catch(() => null);
  if (!answer.ok) {
    const code = json?.error?.code ?? 'unknown';
    throw new Error(`${method} ${path} answered ${answer.status} ${code} (request ${json?.error?.request_id})`);
  }
  return json;
}

// 1. Is this the right server, and is it ready?
const probe = await call('GET', '/api/admin/probe');
const expected = ['api_version', 'origin_allowed', 'product', 'setup_complete', 'supported_versions'];
if (Object.keys(probe).sort().join() !== expected.join()) throw new Error('this address is not the expected server');
if (!probe.setup_complete) throw new Error('the server has no administrator yet');

// 2. Sign in with a bearer token.
const signedIn = await call('POST', '/api/auth/sign-in', { body: { email, password, mode: 'bearer' } });
if (signedIn.mfa_required) throw new Error('this account needs a second step');
const token = signedIn.token;

// 3. Who am I, and what can I open?
const session = await call('GET', '/api/admin/session', { token });
const navigation = await call('GET', '/api/admin/navigation', { token });
const items = navigation.groups.flatMap((group) => group.items);

// 4. What can I configure?
const forms = await call('GET', '/api/admin/settings-form', { token });

console.log(`signed in as ${session.identity.email}`);
console.log(`${items.length} pages, ${forms.groups.length} settings groups`);
console.log('ok');
```

## Where to Go Next

Each topic above has its own page with every route and field. Start with [admin-session-navigation.md](admin-session-navigation.md) and [admin-settings-forms.md](admin-settings-forms.md).

## Route Index

Every admin-facing route the coverage check watches. Topic pages linked above hold the field detail; this list keeps the method and path discoverable from the guide alone.

- `GET /api/audit`
- `GET /api/audit/:id`
- `GET /api/admin/branding/public`
- `GET /api/admin/branding`
- `PUT /api/admin/branding`
- `POST /api/admin/branding/check`
- `GET /api/system/doctor`
- `GET /api/jobs`
- `GET /api/jobs/:plugin/:id/runs`
- `GET /api/auth/login-provider`
- `PUT /api/auth/login-provider`
- `GET /api/auth/login-provider/links`
- `POST /api/auth/login-provider/links`
- `DELETE /api/auth/login-provider/links/:id`
- `POST /api/mfa/totp/begin`
- `POST /api/mfa/totp/confirm`
- `GET /api/mfa`
- `POST /api/mfa/recovery-codes/regenerate`
- `DELETE /api/mfa/totp`
- `GET /api/admin/plugin-screens/:plugin/:id`
- `GET /api/policies`
- `PUT /api/admin/preferences`
- `GET /api/roles/:id`
- `POST /api/roles`
- `PUT /api/roles/:id`
- `DELETE /api/roles/:id`
- `PUT /api/roles/:id/require-mfa`
- `POST /api/screens`
- `GET /api/screens/:key`
- `POST /api/screens/:key/publish`
- `GET /api/screens/:key/versions`
- `POST /api/screens/:key/restore`
- `GET /api/screens/:key/published`
- `DELETE /api/screens/:key`
- `GET /api/security/ip-allowlist`
- `PUT /api/security/ip-allowlist`
- `GET /api/admin/modules/:plugin/:hash`
- `PUT /api/users/:id`
- `DELETE /api/users/:id`
- `POST /api/users/:id/assignments`
- `DELETE /api/users/:id/assignments/:assignmentId`
- `POST /api/auth/sign-out`
- `GET /api/auth/session`
- `POST /api/auth/password-reset/request`
- `POST /api/auth/password-reset/complete`
- `POST /api/auth/email-verification/request`
- `POST /api/auth/email-verification/confirm`
