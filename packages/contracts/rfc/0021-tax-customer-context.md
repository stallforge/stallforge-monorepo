# Tax customer context

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: slot contract

## Summary

Version the tax slot to `0.4.0` so `calculate` input can carry the customer and the customer's group ids.

## Motivation

A tax provider that exempts or reduces tax for a customer class needs to know who is buying. Today it sees only the destination and amounts.

## Detailed design

### Shape (`packages/contracts/slot-shapes/tax.json`)

1. `calculate` input gains optional `customer` with required `customer_id` (`id`) and required `group_ids` (list of `id`).
2. The host's input check already refuses unknown keys, so the field must be in the shape before any caller sends it.
3. The cart sends the key only when the cart belongs to a customer.
4. Group ids are opaque identifiers owned by the customer-accounts plugin; providers that do not use the field ignore it.
5. The payload is ids only, because tax inputs can be logged by providers.

### Contract version

`contract_version` becomes `0.4.0`. The addition is optional so existing tax plugins stay valid.

## Breaking change

No. Optional addition.

## Migration notes

Providers that want exemptions read `customer.group_ids` and match against ids the merchant copied from the group admin routes. Callers pass the key only when they know the customer. Existing tax providers need no change.

## Alternatives

1. Pass group names. Rejected: names are mutable and would force a re-sync of every member on rename.
2. Let the provider look the groups up itself. Rejected: the slot contract should say what a provider receives.

## Discussion period

Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply.
