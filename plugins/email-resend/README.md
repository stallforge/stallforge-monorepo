# @stallforge/email-resend

Reference HTTP email provider for the `notification` slot on the `email`
channel. It posts finished handoff messages to one declared HTTPS domain with
`network.fetch`, keeps the API key in a secret setting the plugin never reads,
and stores only delivery status rows (no addresses or bodies).

## Behavior

- Claims `{ slot: notification, mode: exclusive, scope_value: email }`.
- `describe` returns `{ channels: ['email'] }`.
- `send` validates the handoff input, builds one POST to `api.resend.com`, maps
  HTTP and host failures to notification error codes, and returns
  `{ message_id, status: 'sent' }` on acceptance.
- `getStatus` reads a stored delivery row.
- `prune-deliveries` deletes rows past `prune_after` in pages of 200 until caught up, capped at 100 pages per run (`capped: true` when the cap stops the job).

See `docs/plugins/email-resend.md` for settings, error mapping and how to write
another provider.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It
appears in source code only through the brand module of the contracts package.
Metadata files, such as this readme, the package manifest and the changelog, may
carry it.
