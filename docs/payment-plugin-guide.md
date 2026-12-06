---
title: Writing a payment plugin
section: Guides
order: 50
---

# Writing a payment plugin

A payment plugin fills the `payment` slot. Checkout calls it through the payment contract (`packages/contracts/slot-shapes/payment.json`, version 0.3.0) and never talks to a provider itself. This guide walks through the contract one handler at a time, with the Razorpay plugin (`plugins/payment-razorpay`, described in [the Razorpay plugin page](./plugins/payment-razorpay.md)) as the worked example. Read it together with [Payment ledger](./payment-ledger.md), which explains how checkout records each payment step, and [Checkout under retries, webhooks and crashes](./checkout-races.md), which explains what checkout does when calls repeat or race.

## The manifest

The Razorpay manifest shows everything a provider plugin usually needs:

- `slots: [{ "slot": "payment", "mode": "multi" }]`. Several payment plugins can be installed at once; the storefront names one per tender with `payment.provider`.
- Capabilities `data:own` (its own tables), `events:emit` (for `payment.status_changed`), `crypto:use` (HMAC and SHA-256), `network:fetch` and `settings:read`.
- `network.domains: ["api.razorpay.com"]`. The host refuses every other host. Razorpay takes `amount` as a JSON integer, so the manifest also names that host in `network.integer_amount_host`. Only JSON bodies sent to that one host may carry an integer `amount`; every other money rule still applies (see [Request bodies and the host money rule](./plugins/payment-razorpay.md#request-bodies-and-the-host-money-rule)).
- Settings: `key_id` (a plain string, because the storefront needs it), and the secrets `key_secret`, `api_basic` and `webhook_secret`. All four are `required`, so the host refuses to activate the plugin until they are stored.
- Tables `sessions` (one row per checkout tender), `refunds` (one row per refund key) and `webhook_events` (one row per provider event id).
- `webhooks: [{ "name": "razorpay", "handler": "handleWebhook" }]`, which the host serves at `POST /webhooks/payment-razorpay/razorpay`.

A plugin imports only the SDK. Its source never reads a secret: secrets are used through the <span v-pre>`{{secret.<key>}}`</span> placeholder in an outbound request header, and through `sdk.crypto.hmac`, which names the secret setting instead of taking its value. `settings.get` cannot read a secret.

## createSession: open the provider's flow

Checkout calls `createSession` once per tender with `order_id` (`<attempt id>:<tender number>`), `amount` (a string of integer minor units), `currency` and `test_mode`. The answer holds `session_id`, `status` and an optional `client` object. `client` carries only public values the storefront needs to open the provider's hosted page, and never a secret.

The Razorpay plugin:

1. refuses an `order_id` that is not 1 to 40 printable ASCII characters (Razorpay's `receipt` limit), a currency other than INR and an amount that is not a positive integer string, all with `bad_input`;
2. picks the key for the mode: `test_mode: true` needs a `rzp_test_` key and anything else needs a `rzp_live_` key, otherwise `not_configured`;
3. claims the `order_ref` with `insert_if_absent` before calling Razorpay, so two concurrent calls for the same tender make one Razorpay order (the loser gets `conflict`, and a repeat after success returns the stored session);
4. creates the Razorpay order with `receipt` set to the `order_id`, which Razorpay also treats as an idempotency key;
5. answers `client: { key_id, order_id, amount, currency }` for Razorpay Checkout.

If the provider call fails, the plugin deletes its claim row so a later retry can try again.

## authorize: check what the browser brought back

`authorize` takes `session_id` and at least one of `token` and `provider_payload` (`bad_input` when both are missing). A hosted flow returns values to the browser, and the storefront passes them on as `provider_payload`. The plugin must treat them as untrusted.

The Razorpay plugin takes `razorpay_payment_id`, `razorpay_order_id` and `razorpay_signature` and:

1. computes `hmac_sha256(<stored order id>|<payment id>)` with `sdk.crypto.hmac`, naming `key_secret`, and compares it with `sdk.crypto.compare`. It uses the order id it stored, not the one in the payload. A mismatch answers `declined` with the code `signature_mismatch`;
2. fetches the payment from Razorpay and checks that it belongs to the stored order (`verification_failed` otherwise);
3. maps the payment status: `failed` answers `declined` with `card_declined`; a payment that is not yet authorized or captured answers `declined` with `verification_failed`;
4. stores the result, and for an automatic-capture session with a matching amount and currency, captures it at once.

What checkout does with the answer matters for the codes you choose. `authorized`, `captured` and `pending` move the attempt on. A `declined` answer with `card_declined` fails the attempt. A `declined` answer with any other code keeps the attempt open (HTTP 202 with `state: session_open`), so the shopper can try again and the stock hold stays until it expires.

`completeAction` is the same check after a redirect or 3-D Secure step. The Razorpay plugin fetches the payment once and stores any change.

## capture

`capture` takes the session and the amount. Razorpay can capture only the full authorized amount, so the plugin answers `bad_input` for any other amount, returns the stored result when the payment is already captured, and answers `bad_input` when the payment is not authorized. A lost answer is checked with one payment fetch before it is reported.

## voidPayment and the undo fallback

Some providers can cancel an authorization; Razorpay cannot. Its plugin cancels a session locally while no money is held, and answers `not_supported` once a payment exists.

When checkout must undo a payment (for example the stock hold expired while the shopper was paying), it tries `voidPayment` first. On `not_supported` it reads `getStatus`, calls `capture` with the held amount and then `refund` with the refund key `undo-refund:<attempt id>:<tender number>`. Each step is a row in the orders `payments` ledger (`void` with status `not_supported`, then `capture` and `refund` with status `succeeded`), as described in [Payment ledger](./payment-ledger.md).

## refund: one result per refund key

`refund` takes `session_id`, `amount` and `refund_key`. The same `refund_key` twice must return the first result; an amount above what is left to refund fails with `refund_rejected`.

The Razorpay plugin keeps a `refunds` row per key:

- a key seen before with a different session or amount is a `conflict`; a finished key returns its first result without calling Razorpay;
- a new key needs a captured session and an amount no larger than captured minus refunded;
- the request carries the `X-Refund-Idempotency` header, a UUID-shaped value derived from the refund key with SHA-256, so a retry sends the same key and the same body;
- when a retry finds a pending row, the plugin first fetches the payment and records the refund as done if Razorpay already counts it, so a lost answer never refunds twice.

## getStatus

`getStatus` answers the stored status with the amount and currency. Once a payment is known, the Razorpay plugin answers the paid amount and currency, which checkout compares with the tender before it places the order.

## The webhook: signed, deduplicated, answered first

The host passes the raw body as `body_text` and `body_base64` and lowercases header names. The Razorpay handler:

1. checks `x-razorpay-signature` against `sdk.crypto.hmac` of `body_base64` with `webhook_secret`, before it parses anything (400 on a missing or wrong signature);
2. requires `x-razorpay-event-id` (400 when missing);
3. maps the event (`payment.authorized`, `payment.captured`, `order.paid`, `payment.failed`, `payment.pending`) and ignores unknown events and unknown orders with 200;
4. writes the event id and the session change in one `data.batch` with a `row_absent` precondition on the event id, so a duplicate delivery changes nothing and answers 200 with `duplicate: true`;
5. never moves a session backwards: Razorpay does not promise delivery order, so a late `payment.authorized` after `payment.captured` is ignored;
6. makes no provider call. The answer goes back first; the `payment.status_changed` event then lets checkout fetch `getStatus` and place the order if the shopper's browser never returned.

## Test mode

The contract's `test_mode` input is the only switch. Checkout sets it from the orders `mode` setting. A provider must refuse with `not_configured` when it has no sandbox credentials for test mode, and must never switch mode from any other input. The Razorpay plugin decides by the key prefix: `rzp_test_` for test mode, `rzp_live_` otherwise.

## Testing a payment plugin

- Unit tests run the handlers on the SDK test host with `createTestkitAdapter().create({ network: { fetchImpl } })`. A fake provider answers every outbound call, and the host's real network, money and secret rules apply. The Razorpay fake is `plugins/payment-razorpay/test/support/fake-razorpay.ts`.
- The shared payment slot suite runs through `runPluginCases` with the same `network` option, and an `afterLoad` callback can adapt inputs the provider needs (Razorpay takes INR only).
- The PostgreSQL end-to-end test `packages/runtime/test/e2e/razorpay.e2e.test.mjs` boots the whole checkout with the plugin and the same fake. It covers the browser returning first, the webhook arriving first, a forged signature and the undo by capture then refund.
- The owner-run tool `plugins/payment-razorpay/tools/live-run.mjs` checks the plugin against Razorpay's real test mode (see [the Razorpay plugin page](./plugins/payment-razorpay.md#live-test-mode-run)).

## How a Stripe-style plugin differs

A provider with a richer API maps onto the same contract with fewer workarounds. For example, a provider whose payments can be canceled while authorized answers `voidPayment` with `canceled` instead of `not_supported`, so checkout's undo needs no capture and refund. A provider that allows partial capture accepts a smaller `capture` amount. A provider that sends form-encoded request bodies needs no integer amount host, because form values are strings. A provider that signs webhooks with a timestamp should also refuse old deliveries. Whatever the provider, keep the same rules: verify everything the browser returns on the server, store the provider's ids in the plugin's own tables, make every call safe to repeat, and keep secrets behind the placeholder and `sdk.crypto.hmac`.
