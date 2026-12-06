# @stallforge/payment-manual

Built-in manual payment provider. It approves any token without calling a network
provider, keeps sessions in its own table, and captures or refunds only against
stored amounts. Use it for local and test orders.

## Token convention

| Token                                  | Answer                                      |
| -------------------------------------- | ------------------------------------------- |
| `fail`                                 | `declined` with code `card_declined`        |
| `pending`                              | `pending` (neither authorized nor captured) |
| anything else, or a `provider_payload` | `authorized`                                |

`tok_fail` and `tok_pending` are accepted as older spellings of `fail` and `pending`.

## Repeated calls

Every handler is safe to call again with the same key, with no second effect:

- `createSession` keys the session by the `order_id` it receives. The orders plugin sends one key per
  tender of a checkout, so a retried checkout gets the session it already opened, never a second one.
- `authorize` on a session that already has an answer returns that answer.
- `capture` captures a session once, never above the authorized amount; a repeat returns the first result.
- `voidPayment` on a canceled session answers `canceled` again.
- `refund` is keyed by `refund_key`. Several refunds with their own keys may add up to the captured amount,
  never more (`refund_rejected`).

It needs no network or crypto capability.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
