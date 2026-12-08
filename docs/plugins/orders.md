---
title: Orders
section: Plugins
order: 70
---

# Orders

The orders plugin owns order snapshots, state dimensions, transition logs, change ledgers, checkout attempts, and payment ledger coordination.

## Extend States and Transitions From Plugins

Any plugin can declare a `states` object in its manifest keyed by dimension (for example `order` or `payment`), listing extra `add` state names and allowed `{ from, to }` transition pairs. At runtime, ask the host for the active union instead of hardcoding states:

- `sdk.states.list(dimension)` returns the sorted union of states and transitions contributed by currently active plugins.
- `sdk.states.check({ dimension, from, to })` returns `{ allowed: true }` for valid transitions or fails with `conflict` listing states reachable from `from`.

Neither call needs a capability, plugins cannot mutate state declarations at runtime, and unloading a plugin removes its contributed states immediately.

## Order State Dimensions

Every order tracks four independent state columns:

| Dimension | Column | Default at Placement | Notes |
| --- | --- | --- | --- |
| Order | `state` | `open` | Includes `draft`, `pending`, `completed`, `canceled`; nothing leaves `canceled` or `completed` |
| Payment | `payment_state` | `authorized` (or `captured` on automatic capture) | Tracks authorization, capture, and refund; nothing leaves `refunded` |
| Fulfillment | `fulfillment_state` | `unfulfilled` | Moves through `partially_fulfilled`, `fulfilled`, `shipped`, `delivered`; nothing leaves `canceled` |
| Return | `return_state` | `none` | Default set until a returns plugin adds states |

Checkout copies `email`, `billing_address`, `customer_id` (nullable for guests), `email_normalized`, `email_hash`, `discount_total` (nullable minor units), and `discount_code` (nullable) from the cart snapshot onto the order row. Legacy rows predating discount columns hold `null` for `discount_total`, which service readers expose as `"0"`.

## Transition Log and Change Ledger

`POST /orders/:id/transition` takes `{ dimension, to, reason }` (policy `orders:write`, requiring `Idempotency-Key`), validates via `states.check`, and runs one version-guarded `data.batch` updating the order and appending `order_transitions` and `order_changes` rows (`conflict` on disallowed moves or `stale_version`).

Every order mutation flows through `applyOrderChange`, keeping `order_changes` gapless by `(order_id, seq)` matching the post-update order version. A crash between order insert and the initial `seq` `1` change row repairs cleanly on retry via `initialChange`.

## Payment Capture Modes and Order Payment Routes

See [Payment Ledger](../payment-ledger.md) for the `payments` table schema, multi-tender split rules, authorize-all-or-void-all semantics, refund tender ordering, and ledger invariants. Orders exposes two store settings controlling payment behavior:

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `mode` | `test`, `live` | `test` | Selects the number series and sets `test_mode` on `createSession`; switching modes leaves existing orders unchanged |
| `capture_mode` | `automatic`, `on_fulfillment`, `manual` | `automatic` | Controls when authorized tenders are captured |

Capture timing works as follows:

- `automatic` captures each tender immediately after placement, writing a failed `capture` row and emitting `payment.capture_failed` if capture fails while leaving the order `open` and `authorized`.
- `manual` waits for `POST /orders/:id/capture` (policy `orders:write`, requiring `Idempotency-Key`), accepting an optional `amount`.
- `on_fulfillment` captures automatically when fulfillment first enters `fulfilled` or `shipped`.

`POST /orders/:id/refund` (policy `orders:write`, requiring `Idempotency-Key`) accepts `{ amount, payment_id? }`, updating `payment_state` to `partially_refunded` or `refunded` and writing an audit log entry. `GET /orders/:id/payments` (policy `orders:read`) returns ledger `items` plus the overall and per-tender `summary`.

## Take Consent at Checkout

Storefront checkout can record terms acceptance and an optional marketing choice. You set the policy text and version on the orders plugin; the server compares the storefront payload to those settings and stores the result on the checkout attempt and the placed order. The order row is the record of consent; the privacy plugin is not written to.

| Key | Default | Role |
| --- | --- | --- |
| `policy_version` | `""` | Non-empty value makes consent required on storefront checkout and is the version buyers must accept |
| `terms_url` | `""` | URL of the terms of sale for the storefront to link |
| `privacy_url` | `""` | URL of the privacy policy for the storefront to link |
| `marketing_consent_enabled` | `false` | When true, the storefront may send `consent.marketing` |

`GET /store/checkout/policy` (policy `publishable`) answers `{ consent_required, policy_version, terms_url, privacy_url, marketing_offered }` so a storefront can render the checkbox and links without a staff key.

`POST /store/checkout` and `POST /store/checkout/start` accept an optional `consent: { terms: { accepted: true, policy_version }, marketing? }`. Refusals use these reasons:

- `consent_required` (`bad_input`) when a policy version is set and no consent is sent
- `terms_not_accepted` (`bad_input`) when `terms.accepted` is not exactly `true`
- `policy_changed` (`conflict`) when the sent version does not match the store setting (details include the current `policy_version`)
- `marketing_not_offered` (`bad_input`) when `marketing: true` is sent while marketing is not offered

Accepted consent is stored once on the attempt as `consent_terms_version`, `consent_terms_at`, and `consent_marketing`, then copied onto the order. A retry with the same Idempotency-Key keeps the first record and does not re-validate the policy version. Staff `POST /checkout` neither requires nor records consent, and a `consent` key there fails `bad_input`. Public and customer order answers do not include the consent columns; staff `GET /orders/:id` returns the whole row.

## Pending Orders and Payment Events

When `authorize` (or retry `getStatus`) returns `pending`, checkout extends the inventory hold using `pending` duration (`hold_pending_seconds`, default 3 days), inserts the order in `pending` and `not_paid` state with a `pending` authorization row, and skips committing, capturing, or emitting `order.placed`.

The orders service `payment_event` (no HTTP route) accepts `{ provider, provider_ref, status }` (`authorized`, `captured`, or `failed`), opening the order and committing the hold on authorization or capture, or canceling and releasing stock on failure (`not_found` for unknown `provider_ref`, no-op on repeats). No `order.opened` event is emitted; consumers inspect order state. Orders also subscribes to `payment.status_changed` to apply the same transition for pending orders. See [Checkout Under Retries, Webhooks and Crashes](../checkout-races.md) for attempt states, start and complete routes, automatic undo, and provider event handling.

## Allocate Order Numbers and Purge Test Data

Placed orders allocate sequential numbers from store-scoped series `order` (live) or `order_test` (test) using `numbers.allocate` keyed by `attempt_id` immediately before inserting the order, preventing numbering gaps on retry. Drafts keep `number` and `placed_at` null, and uniqueness applies on `(series, number)`.

`POST /orders/purge-test` (policy `orders:purge`, requiring `Idempotency-Key`) requires `{ confirm: "purge test orders" }` and deletes up to 100 `is_test` orders plus their child rows and attempts per call while voiding issued numbers via `numbers.void` and recording an audit entry. Live orders stay untouched, and any other confirm phrase fails with `bad_input`.

## Create and Convert Staff Drafts

`POST /orders/draft` (policy `orders:write`, requiring `Idempotency-Key`) snapshots `{ cart_id }` into a `draft` order with no number, hold, or payment rows (and records `email_normalized`, `email_hash`, `discount_total`, and `discount_code`). `POST /orders/:id/convert` (same policy and idempotency requirement) takes `{ payment: { provider, token } }`, reserves stock, authorizes payment, allocates a number, and transitions the draft to `open` (`conflict` if short on stock or not a draft). `DELETE /orders/:id` deletes a `draft` order and its child rows (`conflict` for non-draft orders).

## Use Order Services From Other Plugins

Dependent plugins that declare `orders` (`^0.2.0`) in `dependencies` and `plugins:call` in `capabilities` reach order state only through declared services. None of these service handlers is bound to an HTTP route, and every view is built by allow-list without internal fields (`provider_ref`, `attempt_id`, `exchange_rate`, `snapshot_version`).

| Service | Input | Output | Behavior |
| --- | --- | --- | --- |
| `list_by_customer` | `{ customer_id, limit?, cursor? }` | `{ items, next_cursor }` | Lists customer orders newest first (`id` descending), excluding drafts (`limit` 1–50, default 20); reads `null` `discount_total` as `"0"` |
| `list_by_email_hash` | `{ email_hash, limit?, cursor? }` | `{ items, next_cursor }` | Lists orders with that 64-character lowercase hex `email_hash` newest first, excluding drafts (`limit` 1–50, default 20); customer-safe summary fields only, no HTTP route |
| `get_order_for_customer` | `{ customer_id, order_id }` | `{ order }` | Returns allow-listed summary, addresses, discount fields, and lines; throws `not_found` for missing, draft, or foreign orders |
| `claim_guest_orders` | `{ customer_id, email }` | `{ claimed_count, order_ids }` | Requires active customer with `email_verified_at` and matching email (`forbidden` otherwise); claims matching guest non-draft orders through `applyOrderChange` |
| `update_order_contact` | `{ order_id, customer_id?, actor, email?, ship_to?, billing_address? }` | `{ updated }` | Allows edits only when `state` is `pending` or `open` and `fulfillment_state` is `unfulfilled` (`conflict` `order_not_editable`); validates addresses via `customers`, rejects shipping country changes (`country_change_not_supported`), and records only field names in `order_changes` |
| `refund_order` | `{ order_id, amount, refund_key, payment_id?, actor }` | `{ refunded, replayed, parts }` | Refunds through the payment ledger and replays idempotently without touching stock |
| `cancel_order` | `{ order_id, customer_id?, actor, reason? }` | `{ canceled, replayed, inventory }` | Refunds captured balances (`cancel:<order_id>`) or voids uncaptured authorizations, refuses partially captured orders and any order whose `fulfillment_state` is not `unfulfilled` (`conflict` `order_fulfilled`), releases held stock or restocks committed non-backorder lines (`ref` `cancel:<order_id>:<line_id>`, or `cancel:<order_id>:<line_id>:<location_id>` when split across locations, with `reason: "cancel"`) before transitioning to `canceled`, and answers `replayed: true` when already canceled. A failed payment-status update after a void failure is written to the audit log before the `void_failed` conflict is returned. |
| `get_order_for_staff` | `{ order_id }` | `{ order }` | Staff-only allow-listed summary and lines (`id`, `variant_id`, `sku`, `title`, `quantity`) with no customer ownership check |
| `list_order_changes` | `{ order_id, limit?, cursor? }` | `{ items, next_cursor }` | Lists change ledger entries oldest first (`seq` ascending, `limit` 1–200 default 50), filtering out internal `contact_index` backfill entries |
| `get_order_notification_view` | `{ order_id }` | `{ order }` | Returns template fields (`id`, `number`, `email`, `customer_id`, totals, `placed_at`, sanitized `ship_to` without `phone` or `formatted`, and lines) |
| `set_fulfillment_state` | `{ order_id, to, actor }` | `{ order, previous, replayed, capture }` | Requires `state: "open"` (`order_not_open` otherwise); transitions `fulfillment_state` through `applyOrderChange` and triggers `on_fulfillment` capture safely |
| `get_order_document_view` | `{ order_id }` | `{ order }` | Returns document fields (`series`, `number`, `is_test`, `discount_total` with legacy `null` as `"0"`, `discount_code`, nine-key addresses, and lines with line `id`, `variant_id`, and allow-listed `tax_lines`) |
| `set_return_state` | `{ order_id, to, actor, return_id }` | `{ order, previous, replayed }` | Transitions `return_state` against the active plugin state union via `applyOrderChange` and stores `return_id` in the change summary |

## Anonymize Orders On Erasure

Orders stores `email_normalized` (trimmed lowercased address) and `email_hash` (SHA-256 hex digest of `email_normalized`) on checkout and draft creation, and runs the `backfill-email-normalized` job every 60 seconds (up to 100 rows per run) to index legacy rows where `email_normalized` is `null`. Rows without an email store empty strings (`""`) so the backfill filter never reselects them.

On activation, orders subscribes to `privacy.erasure_requested` (`{ request_id, customer_id, email_hash? }`). The handler idempotently anonymizes all orders belonging to `customer_id` and, when `email_hash` is a valid 64-character lowercase hex digest, all guest orders matching `email_hash` — clearing `email`, `email_normalized`, `email_hash`, and `billing_address`, reducing `ship_to` to `{ country, anonymized: true }`, writing only field names in `order_changes`, and emitting `privacy.erasure_completed` with `{ request_id, plugin: "orders" }`.

Because an unsalted SHA-256 `email_hash` can be guessed against a candidate address list, `email_hash` is treated as personal data, excluded from every order view, and cleared upon anonymization. Guest orders placed under an address spelling that normalizes differently are not matched by hash.

## Run Order End-to-End Suites

With PostgreSQL 18 running and `PG_TEST_URL` and `PG_PLUGIN_BUNDLE` configured, run the runtime end-to-end suite:

```bash
npm run test:e2e -w @stallforge/runtime
```

`orders.e2e.test.mjs` proves order states, ledgers, pending events, capture modes, refunds, test purges, and draft conversion, while `payments.e2e.test.mjs` proves multi-tender splits, partial-decline voids, and multi-tender refunds. See [Cart Plugin](cart.md) for snapshot pricing and [Start Here](../start-here.md) for setup.
