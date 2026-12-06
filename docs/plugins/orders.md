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

Checkout copies `email`, `billing_address`, and `customer_id` (nullable for guests) from the cart snapshot onto the order row.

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

## Pending Orders and Payment Events

When `authorize` (or retry `getStatus`) returns `pending`, checkout extends the inventory hold using `pending` duration (`hold_pending_seconds`, default 3 days), inserts the order in `pending` and `not_paid` state with a `pending` authorization row, and skips committing, capturing, or emitting `order.placed`.

The orders service `payment_event` (no HTTP route) accepts `{ provider, provider_ref, status }` (`authorized`, `captured`, or `failed`), opening the order and committing the hold on authorization or capture, or canceling and releasing stock on failure (`not_found` for unknown `provider_ref`, no-op on repeats). No `order.opened` event is emitted; consumers inspect order state. Orders also subscribes to `payment.status_changed` to apply the same transition for pending orders. See [Checkout Under Retries, Webhooks and Crashes](../checkout-races.md) for attempt states, start and complete routes, automatic undo, and provider event handling.

## Allocate Order Numbers and Purge Test Data

Placed orders allocate sequential numbers from store-scoped series `order` (live) or `order_test` (test) using `numbers.allocate` keyed by `attempt_id` immediately before inserting the order, preventing numbering gaps on retry. Drafts keep `number` and `placed_at` null, and uniqueness applies on `(series, number)`.

`POST /orders/purge-test` (policy `orders:purge`, requiring `Idempotency-Key`) requires `{ confirm: "purge test orders" }` and deletes up to 100 `is_test` orders plus their child rows and attempts per call while voiding issued numbers via `numbers.void` and recording an audit entry. Live orders stay untouched, and any other confirm phrase fails with `bad_input`.

## Create and Convert Staff Drafts

`POST /orders/draft` (policy `orders:write`, requiring `Idempotency-Key`) snapshots `{ cart_id }` into a `draft` order with no number, hold, or payment rows. `POST /orders/:id/convert` (same policy and idempotency requirement) takes `{ payment: { provider, token } }`, reserves stock, authorizes payment, allocates a number, and transitions the draft to `open` (`conflict` if short on stock or not a draft). `DELETE /orders/:id` deletes a `draft` order and its child rows (`conflict` for non-draft orders).

## Run Order End-to-End Suites

With PostgreSQL 18 running and `PG_TEST_URL` and `PG_PLUGIN_BUNDLE` configured, run the runtime end-to-end suite:

```bash
npm run test:e2e -w @stallforge/runtime
```

`orders.e2e.test.mjs` proves order states, ledgers, pending events, capture modes, refunds, test purges, and draft conversion, while `payments.e2e.test.mjs` proves multi-tender splits, partial-decline voids, and multi-tender refunds. See [Cart Plugin](cart.md) for snapshot pricing and [Start Here](../start-here.md) for setup.
