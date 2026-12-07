---
title: Notification templates plugin
section: Plugins
order: 70
---

# Notification Templates Plugin

The required `notification-templates` plugin stores per-store templates, renders
them with a logic-less always-escape engine, queues every message in its own
outbox, and hands finished email to a provider plugin through the
[notification slot](../slots/notification.md). It ships no SMTP client and no
mail library.

## Settings

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `default_locale` | string | `en` | Store default locale for the template chain |
| `store_name` | string | empty | Filled into default templates when callers omit it |
| `template_engine` | enum `builtin` \| `slot` | `builtin` | `slot` calls the `template-engine` slot; failures fall back to builtin |
| `max_attempts` | number | `5` | Delivery attempts before a row fails |
| `retry_base_seconds` | number | `60` | First retry delay; doubles each attempt up to 3600 seconds |
| `outbox_retention_days` | number | `30` | Written into `prune_after` when a row is queued |
| `redact_max_hours` | number | `24` | Ceiling for `redact_after` |

## Templates and seeding

Templates live in `notification_templates`, keyed by `locale` and `event_name`,
and are scoped by the host to the current tenant and store. Defaults for
`order.placed`, `order.shipped`, `customer.registered`,
`customer.email_verification_requested`, and
`customer.password_reset_requested` are created on first use in each store
through an atomic seed marker. An operator edit or delete is never overwritten
by a later seed.

The locale chain is the requested locale, then `default_locale`, then `en`.
When no template exists at any step the outbox row is stored with
`body_null: true`, `warning: template_not_found`, `next_attempt_at: null`, and
an audit entry `notification.template_missing`.

Every substituted variable is HTML-escaped in the subject, HTML body, and text
body. Raw markers such as `{{{x}}}`, `{{&x}}`, and `{{#...}}` are refused when
a template is saved. Escaping in the subject can show entities such as `&amp;`
in mail clients when a value contains `&`.

## Queue service

Other plugins call `queue_notification` through `sdk.plugins.call`:

| Field | Notes |
| --- | --- |
| `event_name` | Required event name |
| `recipient_email` | Required address without CR, LF, comma, or angle brackets |
| `locale` | Optional; defaults to the store setting |
| `vars` | Plain object (at most 50 keys, depth 3, string leaves at most 2000 characters) |
| `redactable_fields` | Optional list of top-level `vars` names to redact after send |
| `redact_after` | Optional ISO instant; only with `redactable_fields`; capped at 24 hours |
| `customer_id` | Optional; resolved through `customers.find_by_email` when omitted |
| `idempotency_key` | Optional; duplicate keys replay the existing outbox row |

This plugin does not subscribe to customer account events. The accounts plugin
queues welcome, verification, and reset mail itself through `queue_notification`.

## Order events

On `order.placed` and `order.shipped` the plugin calls the orders service
`get_order_notification_view` and queues mail when the order has a recipient
email. Shipping payloads may include optional `fulfillment_id`,
`tracking_number`, `carrier`, and `tracking_url` (missing values render as
empty strings).

## Outbox statuses and jobs

Outbox statuses are `pending`, `sending`, `sent`, `failed`, `expired`, and
`canceled`. Staff routes:

| Method | Path | Policy |
| --- | --- | --- |
| `GET` | `/notification-outbox` | `notification-outbox:read` |
| `GET` | `/notification-outbox/:id` | `notification-outbox:read` |
| `GET` | `/notification-templates` | `notification-templates:read` |
| `GET` | `/notification-templates/:event_name` | `notification-templates:read` |
| `PUT` | `/notification-templates/:event_name` | `notification-templates:write` |
| `DELETE` | `/notification-templates/:event_name` | `notification-templates:write` |
| `POST` | `/notification-templates/:event_name/preview` | `notification-templates:read` |

Jobs:

| Id | Behavior |
| --- | --- |
| `deliver-outbox` | Claims due rows and calls the notification slot |
| `redact-outbox` | Replaces stored redactable values with `[removed]` at `redact_after` |
| `prune-outbox` | Deletes rows past `prune_after` unless they are live pending or sending with a body |

After a successful send, token-bearing fields are redacted in the same write.
A row whose `redact_after` has already passed is never sent; it becomes
`expired` and is redacted.

## Provider handoff

Delivery calls `ctx.sdk.slots.call` with:

```json
{
  "slot": "notification",
  "handler": "send",
  "input": {
    "channel": "email",
    "to": "<address>",
    "subject": "<subject>",
    "body_text": "<text>",
    "body_html": "<html or null>"
  }
}
```

There is no `provider` argument and no sender, cc, bcc, attachment, or header
field. The host picks the claimant whose channel matches `email`.

Output statuses `queued`, `sent`, and `delivered` mark the row sent.
`failed` is a retryable failed attempt. Thrown `bad_input` fails the row at
once. Thrown `not_found` or `not_configured` returns the row to pending without
using an attempt. `unavailable`, `rate_limited`, and other errors retry with
backoff until `max_attempts`. Providers must not log or store the unredacted
bodies they receive.

## Erasure

On `privacy.erasure_requested` with `{ request_id, customer_id, email_hash? }`
the plugin anonymizes outbox rows linked to `customer_id` and, when
`email_hash` is present, rows whose `recipient_hash` matches. Pending or
sending rows become `canceled`. The handler is safe to run twice and always
emits `privacy.erasure_completed` with
`{ request_id, plugin: "notification-templates" }`.
