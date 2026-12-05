---

title: Manual tax plugin
section: Plugins
order: 40
---

# Manual tax plugin

The built-in tax provider is a rate table the admin edits. It matches each line by destination country, optional region and tax class, then applies one dated rule. See the [tax slot](../slots/tax.md) for the calculate and record contract.

## Rate matching

A rule matches when:

- its country equals the ship-to country
- its region is empty (whole country) or equals the ship-to region
- its tax class equals the line class (`null` or empty means `standard`)
- the validity window contains now (start inclusive, end exclusive; null bounds are open)
- `active` is true

Among matches, the highest `priority` wins. On a tie, a rule with a region beats a country-wide rule, then the lowest id wins. Rules never stack: exactly one rule applies per line.

When nothing matches, that line is taxed at zero with name `No tax`. The call never fails for lack of a rule.

## Tax classes

`standard` is seeded on first rate, class or calculate use (so the data tables already exist). Operators add more classes with `PUT /classes` (codes are `a-z0-9-`). Deleting `standard` is refused. Deleting a class that a rate still uses is refused. There is a small window between the in-use check and the delete where a new rate could land; calculate still matches by the class string on the rate row.

## Includes-tax prices

Every price carries an `includes_tax` flag (default false). Exclusive prices add tax on top of the listed amount. Inclusive prices keep the listed amount as what the customer pays: the cart asks the tax slot for the rate, then rounds the tax share of the gross (`half_up`) and takes net as the remainder. That matches the golden money vectors' keep-gross policy.

## Rounding

Line tax uses integer minor units and `half_up` only. `total_tax` is the sum of line taxes plus shipping tax.

## Shipping tax class

The tax contract takes one tax class per line and none for shipping. Shipping tax uses the plugin setting `shipping_tax_class` (default `standard`) applied to the shipping amount. Per-option shipping tax classes stay in the shipping plugin only; this plugin does not read them.
