---
title: Payment slot
section: Slots
order: 10
---

# Payment Slot

A payment provider opens sessions, authorizes, captures, voids, and refunds payments. Several providers can stay active simultaneously while the host routes each order or tender by plugin name. Field tables and plugin cases live in `packages/contracts/specs/slot-payment.md`, and [Writing a Payment Plugin](../payment-plugin-guide.md) walks through every handler with the Razorpay plugin.

## Open a Session With `createSession`

`createSession` opens a payment session from order id, amount, currency, capture method (`automatic` or `manual`), and optional `test_mode`. Outputs are session id, status, and an optional public `client` map for a hosted flow; failures return `bad_input` or `not_configured`.

## Authorize Payment With `authorize`

`authorize` pays a session with an optional `token` or `provider_payload` map, returning status, a provider code, and an optional redirect URL, or failing with `not_found`, `bad_input`, or `not_configured`.

## Finish Multi-Step Flow With `completeAction`

`completeAction` finishes a payment requiring an extra step such as 3-D Secure from a session id and returns status, failing with `not_found` or `bad_input`.

## Capture Funds With `capture`

`capture` captures all or part of an authorized payment from a session id and optional amount, returning status and the captured amount, or failing with `not_found`, `bad_input`, or `not_supported`.

## Cancel Uncaptured Funds With `voidPayment`

`voidPayment` cancels a payment that is not captured by session id and returns status, failing with `not_found` or `not_supported`.

## Refund Captured Funds With `refund`

`refund` refunds part or all of a captured payment once per refund key given session id, amount, and refund key, returning status and refunded amount. Possible errors are `not_found`, `refund_rejected`, `bad_input`, and `not_supported`.

## Read Stored Payment Status With `getStatus`

`getStatus` reads a stored payment record by session id and returns session id, order id, status, amount, currency, and captured amount, failing with `not_found`.

## Process Inbound Webhooks With `handleWebhook`

`handleWebhook` receives lowercased headers plus the raw body as text and base64, returning an HTTP status and body text or failing with `bad_input` or `not_configured`. See [Checkout Under Retries, Webhooks and Crashes](../checkout-races.md) for how `sdk.inbound.once` and a `row_absent` table check reject duplicate webhook deliveries.
