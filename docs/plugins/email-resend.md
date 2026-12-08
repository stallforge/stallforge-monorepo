---
title: Email Resend plugin
section: Plugins
order: 85
---

# Email Resend Plugin

The email Resend plugin (`plugins/email-resend`) is the reference HTTP email provider for the `notification` slot on the `email` channel. It takes a finished message from the [notification templates](notification-templates.md) handoff, posts it to one fixed HTTPS domain with `network.fetch`, and reports the result in the notification slot's terms. It is a worked example for authors of other providers: the handoff contract is the only input, credentials stay in the plugin's own secret setting, and the plugin brings no mail library.

## Settings

| Key | Type | Required | Meaning |
|-----|------|----------|---------|
| `api_key` | secret | yes | Provider API key. The plugin never reads this value; the host fills `Authorization: Bearer {{secret.api_key}}` when the request is sent. |
| `from_address` | string | yes | From address, for example `Shop <orders@shop.example>`. Checked at send time. |
| `reply_to` | string | no (default empty) | Optional reply-to. An empty value is omitted from the request. |
| `delivery_retention_days` | number | no (default 30) | How long delivery rows are kept before the prune job deletes them. |

## Network

The manifest declares exactly one domain: `api.resend.com`. The host refuses any other host and does not follow redirects.

## Handoff input

`send` accepts the finished message that notification templates hands off:

- `channel` must be `email`
- `to` — one recipient address
- `subject` — string or null
- `body_text` — non-empty plain text
- `body_html` — HTML string or null (omitted from the provider payload when null)

Invalid addresses, control characters in `to` or `subject`, empty text, or oversized fields fail with `bad_input` before any request. A missing or invalid `from_address` fails with `not_configured` with no request.

## Error mapping

HTTP status codes map to notification error codes. Provider response bodies are never copied into errors or return values.

| Status / host error | Code | Delivery job treatment |
|---------------------|------|------------------------|
| 400, 422, other unexpected 4xx, 3xx | `bad_input` | Fail the outbox row at once |
| 401, 403, or `secret_not_set` | `not_configured` | Leave pending; no attempt used |
| 429 | `rate_limited` | Retryable |
| 409, 5xx, `network_failed`, `network_timeout`, unreadable success body | `unavailable` | Retryable |

## Idempotency

Every request carries an `Idempotency-Key` of `sf-` plus 64 hex characters from a SHA-256 of the sender, recipient, subject and both bodies. A retry of the same content repeats the same key so a lost answer does not create a second mail (the provider keeps the key for 24 hours). Two truly identical messages within that window collapse into one send.

## What `sent` means

`send` returns `status: sent` when the API answers 2xx with an id. That means the provider accepted the message, not that the mailbox received it. Bounces and complaints arrive later through provider webhooks, which this plugin does not handle, so `getStatus` never reports `delivered` or a later `failed` from the provider.

## Secret placeholders in message text

Because the host fills secret placeholders in request header values only, a customer-controlled value such as `{{secret.api_key}}` in a subject or body reaches the provider as literal text and cannot leak the key. The plugin adds no escaping of its own.

## Delivery rows

Failed and successful calls store only `status`, `reason`, `provider_id` and `prune_after`. Addresses and bodies are never recorded. A daily `prune-deliveries` job deletes rows whose `prune_after` has passed. It walks pages of 200 until a page comes back short, with a safety cap of 100 pages (20,000 rows) per run, and returns `{ deleted, capped }` so operators can see when a backlog needs another pass.

## Writing another provider

Copy the handoff contract and this plugin's layout. Change only `send.ts` (domain, headers, payload) and `errors.ts` (status table). Keep the manifest domain list fixed and one secret setting with no default. Do not log or store message bodies. Providers must not call `settings.get` for the API key; put the placeholder in a request header.

## Retention at the provider

How long the email provider keeps message content is outside this plugin. Operators choose the provider with that retention in mind; the notification templates plugin redacts its own stored copy of one-time values after send.
