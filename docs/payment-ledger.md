---
title: Payment ledger
section: Guides
order: 40
---

# Payment ledger

The orders plugin records every movement of money as a row in its `payments` table. One order may be paid by
up to three tenders, each from any payment provider. This page explains the rows, how a checkout splits the
total across tenders, and the rules that keep the ledger consistent. The routes themselves are described on the
[Orders](plugins/orders.md) page.

## Rows

| Column | Meaning |
| --- | --- |
| `kind` | `authorization`, `capture`, `refund` or `void` |
| `tender` | The tender number, starting at `0`, in the order the checkout listed them |
| `provider` | The payment plugin that handled the tender |
| `amount` | Minor units as a digit string |
| `status` | `succeeded`, `pending`, `failed` or `not_supported`; only `succeeded` rows count toward totals |
| `provider_ref` | The provider's session id |
| `attempt_id` | The checkout attempt the row belongs to |
| `order_id` | The order, or null for undo rows written before any order existed |

Card tokens and provider payloads are never stored in the ledger or on the checkout attempt.

## Tenders and the split rule

A checkout sends either `payment` (one tender, no amount) or `payments` (one to three tenders):

```json
{
  "cart_id": "…",
  "payments": [
    { "provider": "payment-manual", "token": "test", "amount": "1000" },
    { "provider": "fake-payment", "token": "tok_ok" }
  ]
}
```

- Each `amount` is a positive whole number of minor units, as a string.
- At most one tender may leave out `amount`; it takes whatever remains of the total.
- The amounts must add up to the total the server computed for the cart, exactly. A split that does not add
  up, a tender larger than what remains, or a body with both `payment` and `payments` is `bad_input` before
  any provider is called.
- Replaying the same Idempotency-Key with a different split is `conflict`.

## Authorize all or void all

Tenders are authorized one after another. Each tender opens its own provider session keyed by the attempt id
and the tender number, so a retried checkout finds the session it already opened instead of charging twice.
When there are several tenders, every session asks the provider to authorize only (manual capture at the
provider); the money is captured after the order is placed.

If any tender is declined, fails, or answers `pending` while there are several tenders, the checkout fails:

1. Every tender that already holds money is voided, and a `void` row is written for it.
2. A void the provider refuses is written as a `failed` row and announced with the event `payment.void_failed`
   (`attempt_id`, `tender`, `provider`, `code`) so someone can reconcile it.
3. The stock hold is released and no order is created.
4. The answer is `card_declined`, with `details.tender` naming the tender that failed.

A single tender may still answer `pending`; the order then waits for the provider as described on the
[Orders](plugins/orders.md) page.

## Capture and refund per tender

With automatic capture, each tender is captured right after placement. A manual capture with an `amount` fills
the tenders from the first to the last; without an amount it captures every tender in full.

A refund takes an `amount` and, optionally, a `payment_id`. With `payment_id` the refund stays on that row's
tender. Without it, the amount is taken from the last tender back to the first, so the tender added last is
refunded first. Each tender share is sent to its provider with the refund key plus `:` and the tender number,
and gets its own ledger row. If one share fails, the shares already refunded stay refunded and the same key is
then `conflict`; send a new key for what remains.

`GET /plugins/orders/orders/:id/payments` returns the rows and a summary of authorized, captured, refunded and
voided amounts, overall and per tender.

## The invariant

For every tender, at all times:

- captured is never more than authorized;
- refunded is never more than captured;
- voided is never more than authorized, and a voided tender is never captured.

Capture, refund and void plans are checked against the ledger before any provider call, so an operation that
would break the invariant is `bad_input` and changes nothing. A property test runs long random sequences of
operations over three tenders, including failed provider answers, and checks the invariant after every step.

## Manual provider tokens

The built-in `payment-manual` provider reads the token to choose its answer:

| Token | Answer |
| --- | --- |
| `fail` | `declined` with code `card_declined` |
| `pending` | `pending` |
| anything else | `authorized` |

`tok_fail` and `tok_pending` are accepted as older spellings. Every manual call is safe to repeat with the same
key, and several refunds may add up to the captured amount, never more.
