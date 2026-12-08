---
title: API reference
section: API
order: 11
---

# API reference

Generated from the storefront OpenAPI document. Do not edit this page by hand.

Document version: 0.1.0.

## Catalog

### `GET /plugins/catalog/store/products`

List published storefront products

Returns a page of published products for the storefront catalog.

Operation id: `listProducts`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `category` | query | no | `string` |
| `collection` | query | no | `string` |
| `tag` | query | no | `string` |
| `available` | query | no | `"true" | "false"` |
| `price_min` | query | no | `MinorUnits` |
| `price_max` | query | no | `MinorUnits` |
| `currency` | query | no | `Currency` |
| `sort` | query | no | `"newest" | "title" | "price_asc" | "price_desc"` |
| `limit` | query | no | `number` |
| `cursor` | query | no | `string` |

| Status | Description |
| --- | --- |
| 200 | A page of products |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/products?category=example&collection=example&tag=example&available=true&price_min=example&price_max=example&currency=example&sort=newest&limit=2&cursor=example' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

