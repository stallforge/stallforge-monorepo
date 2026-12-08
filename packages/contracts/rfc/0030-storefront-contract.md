# Storefront contract for the typed client

- Status: proposed
- Author: maintainers
- Date: 2026-12-08
- Affects: storefront API, orders and catalog public answers, runtime routes

## Summary

The storefront subset gets a hand-authored OpenAPI 3.1 document as its contract, plus three additive wire changes the starter needs: checkout consent, public catalog price and availability, and a payment origins route. The typed client and the API reference page both generate from that document.

## Motivation

Plugin routes carry policy and allow-lists but no request or response schemas, and the repository has no OpenAPI document. A typed client and a generated reference page need one reviewed contract before more operations land. Writing the document and the thinnest path through generator, client and response validation first catches a dead end early.

## Detailed design

### OpenAPI 3.1 document

`openapi/storefront.openapi.json` is the contract for the storefront subset (browse, cart, checkout, account, payment origins). Maintainers author it by hand. A contract test checks real answers against it; route-emitted schemas stay out of scope for now. Shared components (`MinorUnits`, `Currency`, `ErrorEnvelope`, product shapes) live under `components.schemas`. Every operation carries `operationId`, `tags`, `x-route`, `security` and documented responses.

Example document fragment:

```json
{
  "openapi": "3.1.0",
  "info": { "title": "Storefront API", "version": "0.1.0" },
  "paths": {
    "/plugins/catalog/store/products": {
      "get": {
        "operationId": "listProducts",
        "x-route": { "plugin": "catalog", "handler": "listStoreProducts" }
      }
    }
  }
}
```

### Checkout consent

Checkout start and single-call routes accept an optional `consent` object:

```json
{
  "terms": { "accepted": true, "policy_version": "terms-2026-01" },
  "marketing": false
}
```

`terms.accepted` is a boolean and `terms.policy_version` is a string. `marketing` is an optional boolean. Once the store sets a policy version, consent is required. The host records consent on the checkout attempt and on the order. A public read route returns the active policy. The order row is the system of record; the version comes from orders plugin settings.

### Public catalog price and availability

Every product answer gains an `available` boolean. When the request names a `currency`, each product also carries `price` `{ "currency": "USD", "min": "199", "max": "499" }` of minor-unit digit strings, and each variant carries `price` `{ "currency": "USD", "amount": "199" }`. Availability is product-level only; per-variant stock waits for an inventory read service.

Example product fragment after the change:

```json
{
  "id": "prod_example_1",
  "title": "Example mug",
  "available": true,
  "price": { "currency": "USD", "min": "1299", "max": "1499" },
  "variants": [{ "id": "var_example_1", "sku": "MUG-1", "price": { "currency": "USD", "amount": "1299" } }]
}
```

### Payment origins route

`GET /store/payment-origins` answers the origins active payment plugins declared:

```json
{
  "items": [
    {
      "plugin": "payment-example",
      "script_src": ["https://pay.example.test"],
      "frame_src": ["https://pay.example.test"],
      "connect_src": ["https://api.pay.example.test"],
      "img_src": []
    }
  ],
  "combined": {
    "script_src": ["https://pay.example.test"],
    "frame_src": ["https://pay.example.test"],
    "connect_src": ["https://api.pay.example.test"],
    "img_src": []
  }
}
```

The mount path follows the storefront plugin convention once the owning plugin declares the route.

## Breaking change

No. All four changes are additive: a new optional request field, new response fields, a new route, and a new document. Existing callers keep working without sending consent or reading the new fields.

## Owner defaults recorded here

- Hand-authored OpenAPI subset for the storefront API (route-emitted schemas later).
- Consent fields and system of record as above (order row; version from orders settings).

## Migration notes

None for existing callers. Later work that generates the typed client regenerates from the document after each additive change.

## Alternatives

Generating the document from route handlers was deferred until handlers carry schemas. A third-party OpenAPI generator was rejected; an in-repo emitter keeps the allow-list empty and matches the existing generate-or-check pattern.
