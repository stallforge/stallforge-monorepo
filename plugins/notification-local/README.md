# @stallforge/notification-local

Built-in local feed notification provider for development and tests. It claims the
`notification` slot for the `feed` channel, records every sent message in its own
store-scoped table without making any network call, and exposes a staff feed route.

## Behavior

- `describe` returns `{ channels: ['feed'] }`.
- `send` accepts channel `feed`, requires a non-empty `to`, caps `body_text` and
  `body_html` at 16 KiB (UTF-8 bytes) by truncating with `truncated: true`, and
  stores the message with status `delivered`.
- `getStatus` returns `{ status, reason: null }` for a stored `message_id`, or
  `not_found` across missing ids and other stores.
- `GET /plugins/notification-local/feed` (policy `notifications:read`) lists stored
  messages newest first, with `limit` (default 50, capped at 100), `cursor`, and
  optional `to` filter.

It needs no network or crypto capability.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It
appears in source code only through the brand module of the contracts package.
Metadata files, such as this readme, the package manifest and the changelog, may
carry it.
