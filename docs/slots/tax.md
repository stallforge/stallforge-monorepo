---

title: Tax slot
section: Slots
order: 30
---

# Tax slot

One tax provider per store. It computes tax for lines in integer minor units and records placed orders. Field tables and plugin cases live in the generated [tax slot contract](../../packages/contracts/specs/slot-tax.md). The built-in provider is the [manual tax plugin](../plugins/tax-manual.md).

## calculate

Computes tax for each line and for shipping. Input is currency, ship-to (country, optional ISO 3166-2 region, optional postal code), lines and optional shipping amount. Output is per-line tax (with optional jurisdiction and rounding), shipping tax and total tax. Errors: `bad_input`, `not_configured`, `unavailable`.

## record

Tells the provider that an order with this tax was placed. Input is order id, currency and total tax. Output is whether the record was accepted. Errors: `bad_input`, `unavailable`.
