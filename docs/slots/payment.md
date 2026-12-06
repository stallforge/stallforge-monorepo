---

title: Payment slot
section: Slots
order: 10
---

# Payment slot

A payment provider opens sessions, authorizes, captures, voids and refunds. Several providers can be active; the host picks one per order by plugin name. Field tables and plugin cases live in the generated [payment slot contract](../../packages/contracts/specs/slot-payment.md). [Writing a payment plugin](../payment-plugin-guide.md) walks through every handler with the Razorpay plugin as the example.

## createSession

Opens a payment session for an order. Input is the order id, amount, currency, capture method (`automatic` or `manual`) and optional `test_mode`. Output is the session id, status and an optional public `client` map for a hosted flow. Errors: `bad_input`, `not_configured`.

## authorize

Pays a session with an optional `token` or `provider_payload` map. Output is status, a provider code and an optional redirect url. Errors: `not_found`, `bad_input`, `not_configured`.

## completeAction

Finishes a payment that needed an extra step such as 3-D Secure. Input is the session id. Output is status. Errors: `not_found`, `bad_input`.

## capture

Captures an authorized payment, all of it or part. Input is the session id and optional amount. Output is status and the captured amount. Errors: `not_found`, `bad_input`, `not_supported`.

## voidPayment

Cancels a payment that is not captured. Input is the session id. Output is status. Errors: `not_found`, `not_supported`.

## refund

Refunds part or all of a captured payment once per refund key. Input is the session id, amount and refund key. Output is status and the refunded amount. Errors: `not_found`, `refund_rejected`, `bad_input`, `not_supported`.

## getStatus

Reads the stored payment record. Input is the session id. Output repeats the session id, order id, status, amount, currency and captured amount. Errors: `not_found`.

## handleWebhook

Receives an inbound provider event. Input is headers plus the raw body as text and base64. Output is an HTTP status and body text. Errors: `bad_input`, `not_configured`. How a handler turns away repeated deliveries with `sdk.inbound.once` beside its own duplicate check is explained in [Checkout Under Retries, Webhooks and Crashes](../checkout-races.md).
