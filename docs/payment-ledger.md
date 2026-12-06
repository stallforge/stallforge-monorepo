---
title: Payment ledger
section: Guides
order: 40
---

# Payment Ledger

The orders plugin records every money operation as an append-only row in its `payments` table. One order can use up to three tenders across any payment providers. See [Orders](plugins/orders.md) for HTTP routes, settings, and state dimensions.

## Ledger Rows

| Column | Meaning |
| --- | --- |
| `kind` | `authorization`, `capture`, `refund`, or `void` |
| `tender` | Zero-based tender index matching checkout order |
| `provider` | Payment plugin name for that tender |
| `amount` | Minor units as a digit string |
| `status` | `succeeded`, `pending`, `failed`, or `not_supported`; only `succeeded` rows count toward totals |
| `provider_ref` | Provider session id |
| `attempt_id` | Checkout attempt id |
| `order_id` | Order id, or `null` for undo rows written before an order exists |

Card tokens and provider payloads are never stored in `payments` or `checkout_attempts`.

## Split Tenders Across Providers

Checkout accepts either `payment` (one tender for the full total) or `payments` (one to three tenders):

```json
{
  "cart_id": "...",
  "payments": [
    { "provider": "payment-manual", "token": "test", "amount": "1000" },
    { "provider": "fake-payment", "token": "tok_ok" }
  ]
}
```

Follow these split validation rules:

- Each `amount` must be a positive whole minor-unit digit string.
- At most one tender may omit `amount`, receiving whatever remains of the server total.
- Amounts must sum exactly to the server-computed cart total; invalid splits or sending both `payment` and `payments` fail with `bad_input` before any provider call.
- Replaying the same `Idempotency-Key` with a different split fails with `conflict`.

## Authorize All or Void All

Checkout authorizes tenders sequentially, opening each session keyed by `<attempt id>:<tender>` so retries reuse existing sessions. Multi-tender checkouts always request manual capture during authorization and capture only after placement.

If any tender declines, fails, or returns `pending` in a multi-tender checkout, checkout aborts placement:

1. Voids every previously authorized or pending tender and writes a `void` row for each.
2. Logs a `failed` `void` row and emits `payment.void_failed` (`attempt_id`, `tender`, `provider`, `code`) if a provider refuses to void.
3. Releases the stock hold without creating an order.
4. Returns `card_declined` with `details.tender` naming the failing tender.

Single-tender checkouts may stay `pending` while waiting for the provider, as described in [Orders](plugins/orders.md#pending-orders-and-payment-events).

## Capture and Refund Order Across Tenders

With `automatic` capture, each tender captures immediately after order placement. With `manual` capture, `POST /orders/:id/capture` captures from the first tender to the last up to an optional `amount`, or captures every tender in full when `amount` is omitted.

`POST /orders/:id/refund` accepts `amount` and optional `payment_id`. Passing `payment_id` restricts the refund to that row's tender; omitting it refunds from the last tender back to the first. Each tender share calls the provider's `refund` with `refund_key` set to `<Idempotency-Key>:<tender>` and writes its own ledger row. If a share fails partway through, completed shares stay refunded and reusing the same `Idempotency-Key` fails with `conflict`.

Call `GET /orders/:id/payments` to inspect the rows and the overall and per-tender totals.

## Ledger Invariant

For every tender, at all times:

- Captured never exceeds authorized.
- Refunded never exceeds captured.
- Voided never exceeds authorized, and a voided tender is never captured.

Capture, refund, and void handlers validate plans against the ledger before calling any provider, rejecting violations with `bad_input`. A property-based test verifies this invariant across long random three-tender operation sequences including provider failures.

## Manual Provider Tokens

The built-in `payment-manual` provider inspects the `token` passed to `authorize`:

| Token | Answer |
| --- | --- |
| `fail` (or `tok_fail`) | `declined` with code `card_declined` |
| `pending` (or `tok_pending`) | `pending` |
| anything else, or `provider_payload` | `authorized` |

Every `payment-manual` handler is idempotent on repeated calls with the same key, and multiple partial refunds can sum up to the captured amount before returning `refund_rejected`.
