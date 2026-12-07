# @stallforge/exchange-rate-manual

Built-in manual exchange-rate provider for the exclusive `exchange-rate` slot. You manage a dated
rate table through `PUT/GET /rates` and `DELETE /rates/:id`, and callers read rates through the
`getRate` and `listRates` slot handlers. See `docs/plugins/exchange-rate-manual.md` for validation,
UTC day rules, and the sold-only-with-an-explicit-price guarantee.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
