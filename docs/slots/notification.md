---
title: Notification slot
section: Slots
order: 40
---

# Notification Slot

A notification provider claims the `notification` slot exclusively for one channel (`scope_value`, such as `feed`, `email`, or `sms`), reporting handled channels, sending or recording messages, and reporting delivery status. Field tables and plugin cases live in `packages/contracts/specs/slot-notification.md`.

The built-in required provider is `notification-local`, which claims channel `feed`, stores messages in a store-scoped table without making network calls, truncates bodies above 16 KiB with a `truncated` flag instead of failing, and serves them newest-first at `GET /plugins/notification-local/feed` (`notifications:read`).

The email channel is served by a separate provider plugin chosen by channel. The
[notification templates](../plugins/notification-templates.md) plugin renders and
queues messages, then sends each finished email through this slot with no
provider argument; the host routes on `input.channel`. The reference provider for
the `email` channel is [Email Resend](../plugins/email-resend.md).

## Report Handled Channels With `describe`

`describe` takes `{}` and returns `{ channels }`, listing channel identifiers such as `["feed"]` with no expected error codes.

## Send One Message With `send`

`send` delivers one message on a declared `channel` with `to`, optional `subject`, `body_text`, and optional `body_html`, returning `{ message_id, status }` (`queued`, `sent`, `delivered`, or `failed`). An empty `to` or unsupported channel fails with `bad_input`, and transient failures return `not_configured`, `unavailable`, or `rate_limited`.

## Check Delivery Status With `getStatus`

`getStatus` reads delivery status for `{ message_id }`, returning `{ status, reason }` where `reason` is `null` or a detail string when `status` is `failed`. Unknown ids and cross-store lookups fail with `not_found`.
