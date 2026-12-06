# @stallforge/shipping-manual

Built-in manual shipping provider implementing the `fulfillment` slot. Admins define shipping zones
covering ISO 3166-1 alpha-2 countries and optional regions, plus `flat`, `free_over`, and `pickup`
options; storefront clients read active countries from `GET /plugins/shipping-manual/store/regions`.
Shipments (`createShipment`, `cancelShipment`, `getTracking`) record locally with no carrier calls.
See `docs/plugins/shipping-manual.md` for zone priority and cart selection checks.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
