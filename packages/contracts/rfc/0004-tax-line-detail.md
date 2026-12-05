# Tax line detail

- Status: accepted
- Author: maintainers
- Date: 2026-12-06
- Affects: slot contract

## Summary

Version the tax slot to `0.3.0` so each calculated line can name its jurisdiction and rounding mode, and `ship_to` can carry an optional postal code. Pickup location and the shipping tax class stay inside the manual shipping plugin and are not part of this change.

## Motivation

Checkout and order snapshots need enough tax line detail to explain a total and to match golden vectors. A destination's subdivision and postal code affect which rule applies. Without jurisdiction and rounding on each line, a storefront cannot show why a rate was chosen or how minor units were rounded.

## Detailed design

### Shape (`packages/contracts/slot-shapes/tax.json`)

1. `calculate` input `ship_to` gains optional `postal_code` (`string|null`).
2. `region` on `ship_to` is an ISO 3166-2 subdivision code (existing field; rule text states the meaning).
3. Each output line gains optional `jurisdiction` (`string|null`) and `rounding` (`enum:half_up,half_even,down`).
4. Keep the rule that a destination with no rule returns zero tax.

### Database shape pin

Add a hand case on the database slot for duplicate-event dedupe: a `batch` with a `row_absent` precondition on a declared unique key inserts once, and a second identical batch fails `precondition_failed`. The data API schema, types and backends already declare and implement `row_absent`; this case only pins the behavior in the slot shape. No change to `data-api.schema.json`, the reference store, the SQLite backend or the Postgres plugin data module.

### Contract version

`contract_version` becomes `0.3.0`. Additions are optional so existing tax plugins stay valid.

## Breaking change

No. Additive before the first public release.

## Migration notes

Tax plugins that know a jurisdiction or rounding mode should return them on each line. Callers that have a postal code pass `ship_to.postal_code`. Plugins that only return zero tax may omit the new fields or return `jurisdiction: null` and a chosen rounding value.

## Alternatives

1. Put jurisdiction only on the order total. Rejected: multi-line carts can span more than one rate and need per-line detail.
2. Encode rounding in the host. Rejected: the provider owns the rate table and must own how it rounds.

## Discussion period

Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply. Pickup location and shipping tax class remain out of this contract.
