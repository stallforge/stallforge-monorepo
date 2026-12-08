---
title: Manual tax plugin
section: Plugins
order: 40
---

# Manual Tax Plugin

The built-in tax provider uses an admin-managed rate table, matching each line by destination country, optional region, and tax class to apply a single active rule. The manual provider receives the optional `customer` object on `calculate` and ignores it. See [Tax Slot](../slots/tax.md) for the `calculate` and `record` handlers.

## Match One Tax Rule per Line

A rule applies when all five checks pass:

- `country` matches the `ship_to` country.
- `region` is empty (country-wide) or matches the `ship_to` region.
- `tax_class` matches the line tax class (`null` or empty defaults to `standard`).
- The validity window (`starts_at` inclusive, `ends_at` exclusive, nulls unbounded) contains the current timestamp.
- `active` is `true`.

Among matches, the highest `priority` wins, then region-specific rules beat country-wide rules, and lowest `id` breaks remaining ties. Exactly one rule applies per line; if no rule matches, the line receives `"0"` tax with name `No tax` without failing.

## Manage Tax Rates and Classes

`PUT /rates`, `GET /rates`, and `DELETE /rates/:id` manage `tax_rates` under `tax:write` and `tax:read`. On first rate, class, or `calculate` call, the plugin ensures `standard` exists in `tax_classes`. Operators manage extra classes (`a-z0-9-`) via `PUT /classes`, `GET /classes`, and `DELETE /classes/:code`, though deleting `standard` or an in-use class fails with `conflict`.

## Calculate Tax-Inclusive Prices

Catalog prices declare `includes_tax` (default `false`). Exclusive prices add computed tax on top of the line amount, whereas inclusive prices preserve the gross customer amount by computing the rounded tax share (`half_up`) from the matched rate and taking net as `gross - tax`, matching the golden money vectors' keep-gross policy.

## Apply Line Rounding and Shipping Tax Class

All line tax calculations use integer minor units and `half_up` rounding, and `total_tax` equals the sum of line taxes plus `shipping_tax`. Because the tax slot contract carries no shipping-specific class field, shipping tax uses the store setting `shipping_tax_class` (default `standard`) rather than per-option classes on shipping options.
