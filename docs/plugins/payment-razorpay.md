---
title: Razorpay payment plugin
section: Plugins
order: 60
---

# Razorpay payment plugin

The Razorpay plugin (`plugins/payment-razorpay`) is the reference payment provider: it opens Razorpay's hosted Checkout, so no card data reaches the platform, and it confirms every payment on the server. The API facts it relies on were checked in the Razorpay documentation before any code was written. How it sends Razorpay's integer amounts through the host is described in [Request bodies and the host money rule](#request-bodies-and-the-host-money-rule).

## API facts this plugin relies on

All pages were fetched on 2026-12-06. Amounts are always integers in the smallest currency unit (paise for INR).

### Orders

- `POST https://api.razorpay.com/v1/orders` takes `amount` (integer, required, smallest sub-unit: ₹299 is `29900`), `currency` (required) and `receipt`.
- `receipt` "can have a maximum length of 40 characters and has to be unique". A longer value is refused with `receipt: the length must be no more than 40.` A 36-character UUID fits. Only ASCII characters are allowed; letters, digits, underscores and hyphens are recommended.
- `receipt` is treated as an idempotency key: a second create call with the same value is refused with 400 `Duplicate request. This request has already been processed.`
- One order can have many payment attempts, and it reaches `paid` only once, so one order never ends with more than one successful payment.
- Order statuses: `created`, `attempted`, `paid`.

Source: https://razorpay.com/docs/api/orders/create/

### Fetching and capturing a payment

- `GET https://api.razorpay.com/v1/payments/{id}` returns the payment entity, which has `id`, `amount`, `currency`, `status`, `order_id`, `amount_refunded`, `refund_status` and `captured`.

Source: https://razorpay.com/docs/api/payments/fetch-with-id/

- `POST https://api.razorpay.com/v1/payments/{id}/capture` takes `amount` (integer, required, equal to the authorized amount) and `currency` (required, equal to the payment currency). A different amount is refused with `Capture amount must be equal to the amount authorized.`, so partial capture is not available.
- Only a payment in the `authorized` state can be captured. Other states get 400 errors such as `Payment is not in authorized state.` or `The payment has already been either captured or voided.`
- Payment statuses: `created`, `authorized`, `captured`, `refunded`, `failed`.

Source: https://razorpay.com/docs/api/payments/capture/

### Refunds

- (a) A captured payment can be refunded in full: `POST https://api.razorpay.com/v1/payments/{id}/refund` with `amount` set to the whole payment amount, or with no `amount`, refunds the entire payment. A smaller amount makes a partial refund.
- (b) The refund `amount` is an integer "in the smallest unit of the currency in which the payment was made". An amount above what was captured is refused with `The refund amount provided is greater than amount captured.`
- Refunds are possible only on payments in the `captured` state. An authorized payment that is never captured is refunded by Razorpay automatically after 3 days. This is why undoing an authorized payment means capture, then refund: there is no void call.
- The answer is a refund entity with `id`, `amount`, `currency`, `payment_id` and `status` (`pending`, `processed` or `failed`).
- The header `X-Refund-Idempotency` makes a refund request idempotent. The key must be at least 10 characters of letters, digits, hyphens and underscores; a retry must send the same body; while the first request is still running, Razorpay answers 409. The header is available in India and Malaysia. A refund `receipt` is also treated as an idempotency key for refunds on the same payment.

Sources: https://razorpay.com/docs/api/refunds/create-normal/ and https://razorpay.com/docs/api/refunds/

### Hosted Checkout

- A successful payment hands back `razorpay_payment_id`, `razorpay_order_id` and `razorpay_signature`.
- The server checks `hmac_sha256(order_id + "|" + razorpay_payment_id, key_secret)` (hex) against `razorpay_signature`, using the order id the server stored, before it fulfils the order.

Source: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/build-integration/

### Webhooks

- Each delivery carries `X-Razorpay-Signature`, the hex HMAC-SHA256 of the raw request body with the webhook secret as the key. The webhook secret is separate from the key secret. The body must not be parsed or re-serialized before the check.
- The same event can arrive more than once. The `x-razorpay-event-id` header is unique per event and identifies duplicates.
- Delivery order is not guaranteed, so `payment.captured` can arrive before `payment.authorized`.

Source: https://razorpay.com/docs/webhooks/validate-test/

- The body is an `event` entity with the event name in `event` and the objects under `payload`: `payload.payment.entity` for `payment.authorized`, `payment.captured`, `payment.failed` and `payment.pending`; `order.paid` carries both `payload.order.entity` and `payload.payment.entity`.

Source: https://razorpay.com/docs/webhooks/payloads/payments/

### Request body encoding

- (d) The orders, capture and refund pages show only `Content-Type: application/json` request bodies with `amount` as a JSON number. Their error notes say:
  - orders: "Pass `amount` as a JSON integer (for example, `100`, not `"100"` or `100.0`)";
  - capture: "Send a JSON body containing both `amount` and `currency`";
  - refund: "A non-integer value (for example a string or a decimal) was passed for the `amount` field."
- The only form-encoded (`application/x-www-form-urlencoded`) request in the fetched pages is the OTP submit call of the server-to-server card flow. The API overview says request parameters are "typically in JSON format".

Sources: https://razorpay.com/docs/api/orders/create/, https://razorpay.com/docs/api/payments/capture/, https://razorpay.com/docs/api/refunds/create-normal/, https://razorpay.com/docs/api/understand/ and https://razorpay.com/docs/payments/payment-gateway/s2s-integration/json/v1/build-integration/cards

## Facts that remain unverified

- Form-encoded request bodies on the orders, capture and refund calls. No page says they are accepted, and the error notes above expect a JSON integer, so the plugin does not use them.
- A maximum length for the `X-Refund-Idempotency` key. The refunds page gives only the minimum (10 characters) and a 36-character UUID as its example, so the plugin sends a 36-character key.
- Whether `receipt` accepts a colon. Checkout opens each tender's session with the order reference `<attempt id>:<tender number>`, so a UUID attempt id gives a 38-character receipt. That length fits, but a colon is outside the recommended set of letters, digits, underscores and hyphens.
- Capture options on order create (`payment_capture`): not in the create page's parameters. Capture timing is a dashboard setting.
- Rate limit numbers: the API overview names HTTP 429 and backoff, with no numbers.
- The hosted Checkout script URL and the test cards that trigger 3-D Secure: not on the fetched pages.
- The five-second webhook answer time and the 24-hour retry window: from the webhook best-practices page, not fetched again for this page.

## Request bodies and the host money rule

The host refuses a JSON request body that holds a number in a field named `amount`, because platform money travels as strings of minor units. Razorpay documents `amount` as a JSON integer, and the documentation does not confirm that form-encoded bodies are accepted.

The owner chose a narrow, declared host option instead of relying on undocumented form encoding. A plugin manifest may name one of its `network.domains` as `network.integer_amount_host`. Only in JSON request bodies sent to that host may a field named exactly `amount` hold a non-negative safe integer. Floats, negative numbers, other money fields, the date rule, every other host and every answer stay refused as before. The Razorpay plugin declares `api.razorpay.com` for both. The contract change is described in `packages/contracts/rfc/0009-integer-amount-host.md`.

The owner also chose to send the `X-Refund-Idempotency` header on every refund call as a second safeguard next to the plugin's own refund ledger. The header value is derived from the payment contract's `refund_key`, so a retry of the same refund always sends the same key and the same body.
