---
title: Writing a payment plugin
section: Guides
order: 50
---

# Writing a Payment Plugin

A payment plugin implements the `payment` slot (`packages/contracts/slot-shapes/payment.json`, version 0.3.0) so checkout never calls payment gateways directly. This guide walks through every handler using the Razorpay reference plugin (`plugins/payment-razorpay`, documented in [Razorpay Payment Plugin](plugins/payment-razorpay.md)) alongside [Payment Ledger](payment-ledger.md) and [Checkout Under Retries, Webhooks and Crashes](checkout-races.md).

## Declare Manifest Capabilities and Settings

A payment plugin manifest declares only what the gateway needs:

- Claim `slots` with `[{ "slot": "payment", "mode": "multi" }]` so multiple providers can run side by side.
- Declare `data:own`, `events:emit`, `crypto:use`, `network:fetch`, and `settings:read` in `capabilities`.
- List allowed outbound hosts in `network.domains` (for Razorpay, `["api.razorpay.com"]`). If your gateway requires JSON integer amounts, set `network.integer_amount_host` as described in [Request Bodies and the Host Money Rule](plugins/payment-razorpay.md#request-bodies-and-the-host-money-rule).
- Declare plain public settings (such as `key_id`) and `secret` settings (such as `key_secret`, `api_basic`, `webhook_secret`) as `required`.
- Declare plugin tables (`sessions`, `refunds`, `webhook_events`) and inbound `webhooks` (for example `POST /webhooks/payment-razorpay/razorpay`).

Never read secrets inside plugin code. Reference secrets in outbound headers using <span v-pre>`{{secret.<key>}}`</span> and pass secret setting names to `sdk.crypto.hmac`.

## Open a Session With createSession

Checkout calls `createSession` once per tender with `order_id` (`<attempt id>:<tender>`), `amount` (minor-unit digit string), `currency`, `capture_method`, and `test_mode`. Return `session_id`, `status`, and an optional public `client` object without secrets.

The Razorpay plugin handles `createSession` in five steps:

1. Validates that `order_id` is 1 to 40 printable ASCII characters, `currency` is `INR`, and `amount` is a positive minor-unit string (`bad_input` otherwise).
2. Selects `rzp_test_` credentials when `test_mode` is `true` and `rzp_live_` otherwise (`not_configured` on mismatch).
3. Claims `order_ref` via `insert_if_absent` before calling Razorpay so concurrent requests open one order (`conflict` while in flight, stored session once complete).
4. Creates the Razorpay order with `receipt` equal to `order_id` and cleans up its claim row if creation fails.
5. Returns `client` with `{ key_id, order_id, amount, currency }` for Checkout.

## Verify Payment Proof in authorize and completeAction

`authorize` takes `session_id` and at least one of `token` or `provider_payload` (`bad_input` if both are omitted). Always treat browser-returned `provider_payload` values as untrusted and verify them on the server.

In Razorpay's `authorize`:

1. Computes `hmac_sha256(<stored order id>|<payment id>)` using `sdk.crypto.hmac` with `key_secret` and `sdk.crypto.compare`, always using the stored Razorpay order id rather than the payload's order id (`declined` with `signature_mismatch` on mismatch).
2. Fetches the payment from Razorpay and verifies its `order_id` matches (`declined` with `verification_failed` otherwise).
3. Maps Razorpay `failed` to `declined` with `card_declined`, and rejects unpaid statuses with `verification_failed`.
4. Persists payment details and captures immediately if `capture_method` is `automatic` and amount and currency match.

Choose return codes carefully. `card_declined` ends the attempt, whereas any other decline code leaves the attempt open (HTTP 202 with `state: "session_open"`) so the shopper can retry. Implement `completeAction` to re-fetch and settle status after 3-D Secure or redirect steps.

## Capture Authorized Funds

`capture` accepts `session_id` and optional `amount`. Because Razorpay supports only full capture, reject any different amount with `bad_input`, return the stored result if already `captured`, reject non-authorized sessions with `bad_input`, and fetch payment status once before failing if an in-flight call's answer was lost.

## Cancel or Fall Back in voidPayment

If your gateway supports canceling an authorization, implement `voidPayment` to cancel and return `canceled`. Razorpay cannot void once a payment exists, so it cancels unpaid local sessions and throws `not_supported` once paid. Checkout then falls back automatically to `getStatus`, `capture`, and `refund` as described in [Automatic Undo](checkout-races.md#automatic-undo) and [Payment Ledger](payment-ledger.md).

## Issue Idempotent Refunds

`refund` takes `session_id`, `amount`, and `refund_key`, returning the same result for repeated calls with the same key and throwing `refund_rejected` if the refund exceeds the remaining captured amount.

In Razorpay's `refund`:

- Rejects reusing an existing `refund_key` with a different session or amount (`conflict`) and returns cached results for completed keys.
- Verifies remaining captured balance and inserts a `pending` row before calling Razorpay.
- Derives a UUID-shaped `X-Refund-Idempotency` header from `refund_key` (see [Razorpay Payment Plugin](plugins/payment-razorpay.md#configure-the-razorpay-plugin)).
- Checks payment `amount_refunded` before resending a request if an earlier call left a `pending` row.

## Report Stored Status in getStatus

Return the stored `session_id`, `order_id`, `status`, `amount`, `currency`, and `captured`. Once Razorpay reports a payment, return the paid `amount` and `currency` so checkout detects any mismatch against the cart total.

## Handle Signed Webhooks

The host passes lowercased `headers`, `body_text`, and `body_base64` to `handleWebhook`. Follow the signature and `row_absent` deduplication pattern in [Checkout Under Retries, Webhooks and Crashes](checkout-races.md#webhook-signature-and-replay-rules). In Razorpay:

1. Verifies `x-razorpay-signature` over `body_base64` using `webhook_secret` before parsing JSON (HTTP 400 on failure) and requires `x-razorpay-event-id` (HTTP 400 if missing).
2. Maps `payment.authorized`, `payment.captured`, `order.paid`, `payment.failed`, and `payment.pending`, ignoring unknown events or orders with HTTP 200.
3. Commits the `webhook_events` insert and session update in one `data.batch` with `row_absent` (`200 { duplicate: true }` on conflict), ignores stale backwards transitions, makes zero outbound provider calls, and emits `payment.status_changed` when status advances.

## Enforce Test Mode

Use the `test_mode` input to choose sandbox versus production credentials (`not_configured` if matching credentials are missing). Never switch mode from any other input. Razorpay checks `rzp_test_` versus `rzp_live_` on `key_id`.

## Test Your Payment Plugin

Test across all four layers:

- Unit-test handlers with `createTestkitAdapter().create({ network: { fetchImpl } })` and a fake HTTP handler (such as `plugins/payment-razorpay/test/support/fake-razorpay.ts`).
- Run the shared slot contract suite using `runSlotSuite('payment', dir, { network: { fetchImpl }, afterLoad })` from `@stallforge/plugin-sdk/slot-suites`.
- Verify live PostgreSQL checkout and races with `packages/runtime/test/e2e/razorpay.e2e.test.mjs`.
- Run `plugins/payment-razorpay/tools/live-run.mjs` against Razorpay test mode as described in [Live Test-Mode Run](plugins/payment-razorpay.md#live-test-mode-run).

## Adapt Other Provider APIs

Providers that support canceling authorizations answer `voidPayment` with `canceled` instead of `not_supported`, skipping the capture-and-refund undo path. Providers supporting partial capture accept smaller `capture` amounts, form-encoded APIs avoid `integer_amount_host`, and timestamped webhook schemes reject deliveries outside their replay tolerance window. Across all providers, verify browser payloads on the server, persist provider ids in plugin tables, keep every operation idempotent, and keep secrets behind host placeholders and `sdk.crypto.hmac`.
