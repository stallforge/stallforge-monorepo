---
title: Catalog plugin
section: Plugins
order: 10
---

# Catalog Plugin

The catalog plugin owns products, variants, and shopper-facing catalog reads. Descriptions accept plain text only (never HTML), product `images` store file ids uploaded via [Media](../media.md), weights use integer grams, and dimensions use integer millimeters with no unit conversion.

See [Start Here](../start-here.md) to boot PostgreSQL and place a test order.

## Catalog Entities and Routes

| Entity | Routes | Notes |
| --- | --- | --- |
| Products | `POST/GET /products`, `GET/PUT /products/:id` | Status is `draft` (default via `default_status` setting), `published`, or `archived`; handle uses `a-z0-9-` |
| Variants | Created with the product | `options` maps names to values; `requires_shipping` defaults to `true`; `tax_class` defaults to `standard` |
| Categories | `POST/GET /categories`, `GET/DELETE /categories/:id` | Optional `parent_id`; delete clears product links in one batch |
| Collections | `POST/GET /collections`, `GET/DELETE /collections/:id` | Same shape without `parent_id` |
| Tags | `POST/GET /tags`, `GET/DELETE /tags/:id` | Same shape without `parent_id` |
| Product types | `POST/GET /product-types`, `GET/DELETE /product-types/:id` | Optional `product_type_id` on products |

Manage links with `PUT /products/:id/links` and option values with `PUT /products/:id/options` (`not_found` for unknown ids). See [Public API](../api.md) and [Caching](../caching.md) for the cached storefront endpoints under `/store/`.

## Filter and Sort Products

`GET /products` accepts only these query parameters:

| Query | Meaning |
| --- | --- |
| `category`, `collection`, `tag` | Entity id |
| `option[<name>]` | Option value (for example `option[Color]=Red`) |
| `available` | `true` or `false` |
| `price_min`, `price_max` | Minor-unit digit strings requiring `currency` |
| `currency` | Required for price filters and price sorts |
| `sort` | `newest`, `title` (default), `price_asc`, or `price_desc` |
| `limit` | Default 20, maximum 100 |
| `cursor` | Opaque page token |

Any unrecognized parameter fails with `bad_input`. One indexed filter drives pagination while plugin code applies remaining filters, returning `next_cursor` when more rows remain. `newest` sorts descending by time-ordered product id, and price sorts read denormalized `product_prices` bounds (`min_minor` and `max_minor` per currency) so prices compare numerically.

## Subscribe to Price and Stock Events

Catalog subscribes to two domain events idempotently:

| Event | Handler | Effect |
| --- | --- | --- |
| `price.changed` | `onPriceChanged` | Receives `{ variant_id, currency }`, queries pricing for that product's variants, and updates `product_prices` |
| `stock.changed` | `onStockChanged` | Receives `{ variant_id, available }` and updates `products.available` |

[Pricing Plugin](./pricing.md) emits `price.changed` on price writes and deletes, and [Inventory Plugin](./inventory.md) emits `stock.changed` after stock changes.

## Services for Other Plugins

| Service | Input | Output |
| --- | --- | --- |
| `get_variants` | `{ ids }` | `{ items }` with each variant's product, SKU, shipping and tax fields |
| `match_products` | `{ product_ids, category_ids?, collection_ids? }` | `{ product_ids }`: the input ids directly linked to any listed category or collection |

`match_products` accepts at most 100 product ids and 50 category or collection ids. Membership is direct, so a product in a child category does not match its parent category.
