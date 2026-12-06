---

title: Catalog plugin
section: Plugins
order: 10
---

# Catalog plugin

The catalog plugin owns products, variants and the shopper-facing list API. Descriptions are plain text (never HTML). Image entries are file ids; the file plugin stores the bytes later. Weight is grams and dimensions are millimeters — there is no unit conversion in this plugin.

See [Start here](../start-here.md) for boot and a placed test order.

## Entities

| Entity        | Routes                                        | Notes                                                                                                         |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Products      | `POST/GET /products`, `GET/PUT /products/:id` | Status is `draft`, `published` or `archived`. Handle is lowercase `a-z0-9-`.                                  |
| Variants      | created with the product                      | Options are a name-to-value object. `requires_shipping` defaults to true. `tax_class` defaults to `standard`. |
| Categories    | `/categories` create, get, list, delete       | Optional `parent_id`. Delete removes product links in one batch.                                              |
| Collections   | `/collections`                                | Same shape without parent.                                                                                    |
| Tags          | `/tags`                                       | Same shape without parent.                                                                                    |
| Product types | `/product-types`                              | Optional `product_type_id` on a product.                                                                      |

Attach categories, collections and tags with `PUT /products/:id/links`. Replace option value rows with `PUT /products/:id/options`. An unknown link id is `not_found`.

## List filters and sorts

`GET /products` accepts only these query names:

| Query                           | Meaning                                        |
| ------------------------------- | ---------------------------------------------- |
| `category`, `collection`, `tag` | Entity id                                      |
| `option[<name>]`                | Option value (for example `option[Color]=Red`) |
| `available`                     | `true` or `false`                              |
| `price_min`, `price_max`        | Minor-unit digit strings; require `currency`   |
| `currency`                      | Required for price filters and price sorts     |
| `sort`                          | `newest`, `title`, `price_asc` or `price_desc` |
| `limit`                         | Default 20, cap 100                            |
| `cursor`                        | Opaque page token                              |

Any other query name is `bad_input`. One indexed filter drives paging; remaining filters apply in plugin code. The response always carries `next_cursor` when more rows remain.

`newest` orders by product id descending (time-ordered identifiers). Price sorts read the denormalized `product_prices` table (`min_minor` / `max_minor` per currency) so money compares numerically.

## Events

The catalog subscribes to:

| Event           | Handler          | Effect                                                                                                                 |
| --------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `price.changed` | `onPriceChanged` | Payload `{ variant_id, currency }`. Asks the pricing service for that product's variants and upserts `product_prices`. |
| `stock.changed` | `onStockChanged` | Payload `{ variant_id, available }`. Updates `products.available`.                                                     |

Both handlers are idempotent. The pricing plugin emits `price.changed` on every price write and delete; see [Pricing plugin](./pricing.md). The inventory plugin emits `stock.changed` after every successful stock change; see [Inventory plugin](./inventory.md).
