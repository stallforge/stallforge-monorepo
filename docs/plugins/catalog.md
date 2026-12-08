---
title: Catalog plugin
section: Plugins
order: 10
---

# Catalog Plugin

The catalog plugin owns products, variants, and shopper-facing catalog reads. Descriptions accept plain text or Markdown without the `<` character, product `images` store file ids uploaded via [Media](../media.md), weights use integer grams, and dimensions use integer millimeters with no unit conversion on write.

See [Start Here](../start-here.md) to boot PostgreSQL and place a test order.

## Catalog Entities and Routes

| Entity | Routes | Notes |
| --- | --- | --- |
| Products | `POST/GET /products`, `GET/PUT /products/:id` | Status is `draft` (default via `default_status` setting), `published`, or `archived`; handle uses `a-z0-9-` |
| Variants | Created with the product; `PUT /products/:id/variants/:variant_id` | `options` maps names to values; `requires_shipping` defaults to `true`; `tax_class` defaults to `standard` |
| Categories | `POST/GET /categories`, `GET/DELETE /categories/:id` | Optional `parent_id`; delete clears product links in one batch |
| Collections | `POST/GET /collections`, `GET/PUT/DELETE /collections/:id` | Same shape without `parent_id`; handle changes record redirects |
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

## Handle Redirects

When a product or collection handle changes, the write records the previous handle in `handle_redirects` in the same batch as the entity update. Live handles always win over redirects.

| Route | Behavior |
| --- | --- |
| `GET /store/products/by-handle/:handle` | Published live handle answers 200 with the storefront product view; an old handle answers 301 with a `location` header and a `redirect` body; draft, archived, or unknown handles answer 404 |
| `GET /store/collections/by-handle/:handle` | Same redirect rules for collections |
| `GET /handle-redirects` | Staff list with optional `kind` filter |
| `DELETE /handle-redirects/:id` | Staff remove one redirect row |

The plugin mounts at `/plugins/catalog`, so the 301 `location` hard-codes that prefix. A gateway that rewrites the mount path breaks the header; the body `redirect.handle` stays correct. Deleting a collection leaves its redirect rows; the by-handle read then answers 404 because the target no longer exists.

## Description Format

Create and update refuse any description that contains `<`, with `bad_input` and `details.reason` `description_format_invalid`. Markdown without that character is accepted. Storefronts must render the field as plain text or Markdown. Existing stored rows are not rewritten.

## Keyword Search

`GET /store/catalog/search?q=` is a publishable route (rate limit 5 per second per client). It matches published products by title, handle, or variant SKU, case-insensitively, and returns the same public product shape as the product list.

Ranking order: exact handle or SKU, then prefix matches, then contains matches, with ties broken by lower-cased title then id. Results page with an opaque `cursor`. The scan is capped by the `search_scan_limit` setting (default 5000 rows per table, hard cap 50000); when the cap stops the scan the body sets `truncated` to true.

## Show Price and Availability

Every public product answer (`GET /store/products`, `GET /store/products/:id`, `GET /store/products/by-handle/:handle`, and `GET /store/catalog/search`) carries:

| Field | Meaning |
| --- | --- |
| `available` | Boolean from the stored product flag (product-level only) |
| `price` | `null`, or `{ currency, min, max }` as minor-unit digit strings from the stored `product_prices` bounds |

Pass optional `currency` as three capital letters (`INR`, `USD`). Without `currency`, `price` is null. A malformed value (`inr`, `INRX`) fails `bad_input` on every public product route, including the list route even when you are not filtering or sorting by price.

Single-product answers (by id and by handle) also set `variants[].price` to the minor-unit string for quantity 1 from the pricing service, or null when that variant has no price or a quantity rule refuses quantity 1. List and search answers always send null for `variants[].price` so a list never runs a pricing call per product.

Known gap: there is no inventory read service yet, so the public shape has no per-variant stock and no low-stock flag. A sold-out label is product-level only until that service exists.

## Display Units

The `unit_system` setting is `metric` (default) or `imperial`. The storefront product view adds `unit_system`, per-variant `weight_display`, and `dimensions_display` converted from the stored grams and millimeters. Stored values never change.

## Variant Shipping Fields

Variants carry optional `origin_country` (two capital letters), `customs_code` (6 to 10 digits after removing dots and spaces), `weight_grams`, `length_mm`, `width_mm`, `height_mm`, and a stored `volumetric_weight_grams` computed when all three dimensions exist using the `volumetric_divisor` setting (cubic millimeters per gram, default 5000). The `get_variants` service also returns `chargeable_weight_grams`, the larger of actual and volumetric weight. Edit these fields with `PUT /products/:id/variants/:variant_id`.
