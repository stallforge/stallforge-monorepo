---
title: Razorpay payment plugin
section: Plugins
order: 80
---

# Razorpay Payment Plugin

The Razorpay plugin (`plugins/payment-razorpay`) is the reference payment provider. It opens Razorpay's hosted Checkout so card data never touches the platform and confirms every payment on the server. See [Request Bodies and the Host Money Rule](#request-bodies-and-the-host-money-rule) for how integer amounts cross the host boundary, and see [Writing a Payment Plugin](../payment-plugin-guide.md) for a handler-by-handler implementation walkthrough.

## Checked Razorpay API Facts

All facts below were fetched from Razorpay documentation on 2026-12-06. Amounts are always integers in the smallest currency sub-unit (paise for INR).

### Orders

- `POST https://api.razorpay.com/v1/orders` requires `amount` (integer sub-units, so ₹299 is `29900`) and `currency`, and accepts `receipt`.
- `receipt` permits up to 40 unique ASCII characters (`receipt: the length must be no more than 40.` on overflow; letters, digits, underscores, and hyphens are recommended, and a 36-character UUID fits).
- `receipt` acts as an idempotency key, returning HTTP 400 (`Duplicate request. This request has already been processed.`) on duplicates.
- One Razorpay order can have multiple payment attempts and reaches `paid` at most once. Order statuses are `created`, `attempted`, and `paid`.
- Source is `https://razorpay.com/docs/api/orders/create/`.

### Payment Fetch and Capture

- `GET https://api.razorpay.com/v1/payments/{id}` returns the payment entity with `id`, `amount`, `currency`, `status`, `order_id`, `amount_refunded`, `refund_status`, and `captured` (source `https://razorpay.com/docs/api/payments/fetch-with-id/`).
- `POST https://api.razorpay.com/v1/payments/{id}/capture` requires full-amount `amount` (integer) and `currency`, rejecting mismatches (`Capture amount must be equal to the amount authorized.`) and non-authorized states (`Payment is not in authorized state.` or `The payment has already been either captured or voided.`).
- Payment statuses are `created`, `authorized`, `captured`, `refunded`, and `failed` (source `https://razorpay.com/docs/api/payments/capture/`).

### Refunds

- `POST https://api.razorpay.com/v1/payments/{id}/refund` refunds full or partial amounts in minor-unit integers, refusing amounts exceeding captured totals (`The refund amount provided is greater than amount captured.`).
- Only `captured` payments can be refunded, and uncaptured authorized payments auto-refund after 3 days with no void endpoint (requiring capture then refund to undo).
- Refund responses include `id`, `amount`, `currency`, `payment_id`, and `status` (`pending`, `processed`, or `failed`).
- `X-Refund-Idempotency` (supported in India and Malaysia; at least 10 characters of letters, digits, hyphens, and underscores; HTTP 409 while in flight) and refund `receipt` enforce idempotency.
- Sources are `https://razorpay.com/docs/api/refunds/create-normal/` and `https://razorpay.com/docs/api/refunds/`.

### Hosted Checkout

- Successful hosted Checkout returns `razorpay_payment_id`, `razorpay_order_id`, and `razorpay_signature`.
- Verify `hmac_sha256(order_id + "|" + razorpay_payment_id, key_secret)` in hex against `razorpay_signature` using your server-stored order id before fulfilling (source `https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/build-integration/`).

### Webhooks

- `X-Razorpay-Signature` holds the hex HMAC-SHA256 of the exact raw request body keyed by `webhook_secret` (separate from `key_secret`).
- `x-razorpay-event-id` uniquely identifies each event across duplicate deliveries, and delivery order is not guaranteed (`payment.captured` can arrive before `payment.authorized`; source `https://razorpay.com/docs/webhooks/validate-test/`).
- Event JSON carries `event` and `payload.payment.entity` for `payment.authorized`, `payment.captured`, `payment.failed`, and `payment.pending`, plus `payload.order.entity` on `order.paid` (source `https://razorpay.com/docs/webhooks/payloads/payments/`).

### Request Body Encoding

- Orders, capture, and refund endpoints expect `Content-Type: application/json` with integer JSON `amount` values and reject string or decimal `amount` values.
- Only the server-to-server card OTP call in the fetched pages used `application/x-www-form-urlencoded`.
- Sources are the orders, capture, refund, API overview (`https://razorpay.com/docs/api/understand/`), and S2S card (`https://razorpay.com/docs/payments/payment-gateway/s2s-integration/json/v1/build-integration/cards`) documentation pages.

## Facts That Remain Unverified

- Whether orders, capture, and refund accept form-encoded bodies (not documented, so JSON integers are used).
- Maximum length for `X-Refund-Idempotency` (only a 10-character minimum and 36-character UUID example appear, so the plugin sends a 36-character UUID-shaped string).
- Whether `receipt` accepts `:` safely alongside `<attempt id>:<tender>` (38 characters fits 40, though `:` sits outside recommended characters).
- Order-create `payment_capture` options (capture timing is configured in the Razorpay dashboard).
- Numeric API rate limits beyond HTTP 429 and backoff guidance.
- Hosted Checkout script URL, 3-D Secure test cards, and webhook timeout/retry windows (not re-fetched on those pages).

## Request Bodies and the Host Money Rule

The host normally rejects JSON numbers in any `amount` field because platform money travels as minor-unit digit strings. Because Razorpay documents `amount` as a JSON integer, the manifest declares `api.razorpay.com` in both `network.domains` and `network.integer_amount_host`, allowing non-negative safe integers solely in `amount` fields of JSON requests sent to that one host while keeping every other money guard active (`packages/contracts/rfc/0009-integer-amount-host.md`).

The plugin also sends `X-Refund-Idempotency` derived deterministically from `refund_key` on every refund call beside its own refund ledger.

## Configure the Razorpay Plugin

Only `INR` is supported, using paise strings inside the platform and integer paise on the wire. Follow these setup steps:

1. Generate test API keys (`rzp_test_...`) in the Razorpay test dashboard; use `rzp_live_...` only when the orders `mode` setting is `live` (`not_configured` on mismatch).
2. Store plain `key_id` plus secret settings `key_secret`, `webhook_secret`, and `api_basic` (base64 of `<key id>:<key secret>`, printed via `node plugins/payment-razorpay/tools/encode-credentials.mjs --env-file <path>`) using host `setSetting` and `setSecret` calls before activating the plugin.
3. Point a dashboard webhook to `https://<your public host>/webhooks/payment-razorpay/razorpay` with your `webhook_secret` and subscribe to `payment.authorized`, `payment.captured`, `payment.failed`, `payment.pending`, and `order.paid` (unsupported events return HTTP 200 and are ignored).
4. Keep checkout `Idempotency-Key` values to UUID length (36 characters) so `<attempt id>:<tender>` stays within Razorpay's 40-character `receipt` limit (`bad_input` if longer).
5. Use any string for `refund_key`; the plugin hashes it with SHA-256 into a 36-character UUID-shaped `X-Refund-Idempotency` header.
6. Use Razorpay's documented test cards (including 3-D Secure cards) for manual test checkouts.

## Live Test-Mode Run

`plugins/payment-razorpay/tools/live-run.mjs` exercises real Razorpay test mode by booting a scratch kernel against local PostgreSQL, creating an INR product and cart, opening a loopback Checkout page, completing the order after you pay, printing the order number, payment ledger, and session status, and exiting `0` (`result: PASS`) or `1` (`result: FAIL`):

1. Create an env file outside every git working tree (for example `~/secrets/razorpay-test.env`) containing `RAZORPAY_KEY_ID=rzp_test_...`, `RAZORPAY_KEY_SECRET=...`, and `RAZORPAY_WEBHOOK_SECRET=...`.
2. Export `PG_TEST_URL` and `PG_PLUGIN_BUNDLE` as required for PostgreSQL tests.
3. Run `node plugins/payment-razorpay/tools/live-run.mjs --env-file ~/secrets/razorpay-test.env`, open the printed local URL, and complete payment with a 3-D Secure test card.
4. Optionally expose the printed webhook URL via a tunnel, register it in Razorpay test mode, and pass `--webhook-wait <seconds>` (`--pay-timeout <seconds>` defaults to `600`); without `--webhook-wait`, server-side payment fetch confirms payment alone.

The tool redacts all secrets, exits `2` on missing `--env-file`, in-repo env paths, missing variables, or non-test keys, exits `9` when `--env-file` does not exist, and fails checkout start with `not_configured` without printing secrets when credentials are wrong.
