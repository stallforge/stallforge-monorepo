# Payment session contract

- Status: accepted
- Author: maintainers
- Date: 2026-12-06
- Affects: slot contract, error codes

## Summary

Version the payment slot to `0.2.0` so a storefront can open a provider-hosted flow from `createSession`, finish payment with either a token or a provider payload, represent asynchronous acceptance as `pending`, and hear `not_supported` when a provider cannot void, capture or refund.

## Motivation

A storefront needs public values (for example a provider order id and a public key id) to open a hosted checkout. Some providers return more than one opaque string after the browser step. Asynchronous methods accept a payment before the money is confirmed. Providers without a void API must refuse with a listed code instead of inventing one. None of that fits the `0.1.0` shape.

## Detailed design

### Shape (`packages/contracts/slot-shapes/payment.json`)

1. `createSession` output gains optional `client` (`map|null`): public values the storefront needs for the provider's hosted flow. The value never carries a secret.
2. `authorize` input gains optional `provider_payload` (`map`) next to `token`. `token` becomes optional so a provider may read either field; at least one must be present or the call fails `bad_input`.
3. Every status enum gains `pending`: the provider accepted the method asynchronously and has not confirmed authorization or capture. `pending` is neither authorized nor captured.
4. `createSession` input gains optional `test_mode` (`bool`, default false). When true the provider must use sandbox credentials and must refuse the session with `not_configured` if it has none. A provider never switches mode by any other input.
5. `voidPayment`, `capture` and `refund` list the new error code `not_supported`.

### Error codes (`packages/contracts/error-codes.json`)

Add `not_supported` (HTTP 501, category `payment`): the provider does not support this operation.

### Rules

- A webhook handler must not make provider calls before it answers the host.
- Plugin cases that expect `not_supported` from `voidPayment` create the session with `order_id` `no-void`.

### Contract version

`contract_version` becomes `0.2.0`. Existing fields stay; additions are optional so existing plugins remain valid.

## Breaking change

No. Additions are optional fields, an enum extension, and a new listed error code before the first public release.

## Migration notes

Payment plugins that offer a hosted flow should return a `client` map from `createSession`. Plugins that need more than one opaque value after the browser step should read `provider_payload`. Plugins that accept asynchronous methods should return status `pending`. Plugins that cannot void, capture or refund a session should answer with `not_supported`. Callers that open a sandbox session pass `test_mode: true`.

## Alternatives

1. Encode the client payload inside `session_id`. Rejected: the storefront would have to parse a private id, and secrets could leak into browser state.
2. Replace `token` with an object. Rejected: existing plugins and the payment template already use a string token; an optional map beside it keeps them valid.
3. Reuse `unavailable` for unsupported operations. Rejected: `unavailable` means retry later; unsupported means the operation will never work for this provider.

## Discussion period

Owner decision recorded in the phase context for the storefront payment session contract. Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply.
