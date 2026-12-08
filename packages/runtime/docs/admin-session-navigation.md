# Admin probe, session and navigation

These three routes are what every admin client needs before it can draw anything. They live on the public API. Cross-origin browser access follows the operator allow-list in `ADMIN_ORIGINS`.

## Probe

`GET /api/admin/probe` is public. It answers a fixed five-key object and nothing else:

- `product`
- `api_version`
- `supported_versions`
- `origin_allowed` (true only when the request `Origin` matches an entry of `ADMIN_ORIGINS`)
- `setup_complete`

The response always sets `access-control-allow-origin: *` and `cache-control: no-store`. It never sets credentials headers and never names a plugin, user, path or host.

## Session

`GET /api/admin/session` requires a signed-in staff actor. It returns that actor's identity, address, sorted permission list, role names, `superuser`, MFA flags, session expiry and the store name. MFA fields stay false until the MFA status service is bound. An anonymous call answers 401.

## Navigation

`GET /api/admin/navigation` requires a signed-in actor. The answer is rebuilt from live plugin manifests on every call:

- Core Home and Platform items are filtered with the caller's grants. An entry without a usable permission is absent, not marked disabled. Groups with no visible item are omitted except Home.
- Plugin `screens[]` and `admin[]` entries attach only to points listed in the contracts extension-points document. Unknown points are skipped.
- An entry is returned only when the caller holds its permission, its optional feature is active, and its `<plugin>/<id>` is not listed in the core setting `admin.disabled_contributions`.
- Module file paths never appear in the answer.

A plugin that is installed, upgraded or detached changes the next navigation answer with no admin rebuild.

## Origins and `x-admin-request`

Set `<PREFIX>_ADMIN_ORIGINS` to a comma-separated list of exact origins (for example `https://admin.example.test,http://localhost:5173`). At most 20 entries. `http` is allowed only for loopback hosts.

For a listed origin the API answers preflight with the exact origin, credentials allowed, and the header list `Content-Type, Authorization, Idempotency-Key, X-Admin-Request`. An unlisted origin gets no CORS headers. `Origin: null` and malformed origins are treated as unlisted.

A cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` from a foreign origin is refused unless that origin is listed and the request carries `x-admin-request`. Bearer tokens are not ambient, so they skip that check. The session cookie stays `SameSite=Strict`, so a different-site admin signs in with bearer mode.

See also [admin-jobs-audit-health.md](admin-jobs-audit-health.md) for the Jobs, Audit and Health read models.
