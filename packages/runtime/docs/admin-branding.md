# Admin branding

The admin shows one product name, one accent color and an optional logo address. The sign-in screen reads them with no session.

## Routes

| Method | Path                         | Permission         | Notes                                                   |
| ------ | ---------------------------- | ------------------ | ------------------------------------------------------- |
| GET    | `/api/admin/branding/public` | public (`sign-in`) | Three fields only. `Cache-Control: public, max-age=60`. |
| GET    | `/api/admin/branding`        | `setting:read`     | Same fields plus a composite `version`.                 |
| PUT    | `/api/admin/branding`        | `setting:write`    | Idempotency required. Refuses a stale version.          |
| POST   | `/api/admin/branding/check`  | `setting:read`     | Returns the contrast check list without storing.        |

## What is checked

- Accent must be `#` plus six hex digits.
- Product name is 1 to 60 characters with no markup or control characters.
- Logo address is `https://…` or a same-origin path starting with `/`, with no `..`, no credentials, and at most 500 characters.
- Contrast is checked on the colors the stylesheet derives from the accent (text on accent, accent text on surfaces, focus ring), in light and dark. A failing accent answers `bad_input` with the check list and nothing is stored.

## Change the accent from the command line

```bash
TOKEN=… # a bearer token with setting:write
VERSION=$(curl -s -H "authorization: Bearer $TOKEN" http://127.0.0.1:8787/api/admin/branding | jq -r .version)
curl -s -X PUT http://127.0.0.1:8787/api/admin/branding \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -H "idempotency-key: $(uuidgen)" \
  -d "{\"version\":\"$VERSION\",\"product_name\":\"Shop admin\",\"accent\":\"#245B8A\",\"logo_url\":null}"
```

A failing accent (for example `#33AA22`) answers 400 with `error.details.checks`.

## Rollback

Previous values stay in the audit log as `setting.change` rows for `core/branding.*`. Send the earlier values with the current version from `GET /api/admin/branding`.
