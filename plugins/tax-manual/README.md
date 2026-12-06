# @stallforge/tax-manual

Built-in manual tax provider implementing the `tax` slot from an admin-managed rate table and tax
classes (`PUT/GET /rates`, `DELETE /rates/:id`, `PUT/GET /classes`, `DELETE /classes/:code`,
`shipping_tax_class`, and integer minor-unit `half_up` rounding). Returns `"0"` tax without failing
when no rate matches. See `docs/plugins/tax-manual.md` for full rule matching and inclusive-tax
behavior.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
