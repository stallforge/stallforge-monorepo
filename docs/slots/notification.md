---

title: Notification slot
section: Slots
order: 40
---

# Notification slot

A notification provider claims the `notification` slot exclusively for one channel (`scope_value`, such as `feed`, `email`, or `sms`). It reports the channels it handles, records or sends messages, and reports delivery status. Field tables and plugin cases live in `packages/contracts/specs/slot-notification.md`.

The built-in required provider is `notification-local`, which claims channel `feed`, stores messages in its own store-scoped table without making network calls, truncates bodies above 16 KiB with a `truncated` flag instead of failing, and serves them newest-first at `GET /plugins/notification-local/feed` (`notifications:read`).

## describe

Lists the channels the plugin delivers. Input is `{}`. Output is `{ channels }`, a list of channel identifiers such as `["feed"]`. Errors: none.

## send

Sends one message on a declared channel. Input is `channel`, `to`, optional `subject`, `body_text`, and optional `body_html`. Output is `{ message_id, status }` where `status` is `queued`, `sent`, `delivered`, or `failed`. An empty `to` or unsupported channel fails with `bad_input`. Errors: `bad_input`, `not_configured`, `unavailable`, `rate_limited`.

## getStatus

Reads the delivery status of a stored message. Input is `{ message_id }`. Output is `{ status, reason }`, where `reason` is `null` or an error detail string when `status` is `failed`. Unknown ids and cross-store lookups fail with `not_found`. Errors: `not_found`.
