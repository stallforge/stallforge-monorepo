---
title: Orders
section: Plugins
order: 20
---

# Orders

The orders plugin owns the order record, payment and fulfillment dimensions, the transition log, and the change ledger. Later sections on this page cover payment capture. This page starts with how any plugin extends the declared state machines.

## Adding States and Transitions From a Plugin

Every plugin may declare a `states` object in its manifest. Each key is a dimension name (for example `order` or `payment`). Under a dimension, `add` lists extra state names and `transitions` lists allowed `{ from, to }` pairs. The host validates those fields when the manifest loads.

At runtime, plugins do not keep a private copy of the graph. They ask the host:

- `sdk.states.list(dimension)` returns the sorted union of every `add` name and the sorted unique `{ from, to }` pairs declared for that dimension by **active** plugins.
- `sdk.states.check({ dimension, from, to })` returns `{ allowed: true }` when both names are in that union and some active manifest declares the pair. Otherwise it fails with `conflict` and includes the states allowed from `from`.

Neither call needs a capability. There is no write method: plugins cannot change declarations through the host area. An inactive or unloaded plugin contributes nothing to the union, so its states and transitions disappear from both calls until it is active again.

## State Dimensions

An order carries four independent state columns:

| Dimension | Column | Default at placement | Notes |
|-----------|--------|----------------------|-------|
| order | `state` | `open` | Also `draft`, `pending`, `completed`, `canceled`. Nothing leaves `canceled` or `completed`. |
| payment | `payment_state` | `authorized` (or `captured` after automatic capture) | Through authorization, capture and refund. Nothing leaves `refunded`. |
| fulfillment | `fulfillment_state` | `unfulfilled` | Through partial, fulfilled, shipped, delivered. Nothing leaves `canceled`. |
| return | `return_state` | `none` | The default set is only `none` until a returns plugin adds more. |

Checkout copies `email`, `billing_address` and `customer_id` (nullable for guests) from the cart snapshot onto the order row.

## Transition Log and Change Ledger

`POST /orders/:id/transition` with `{ dimension, to, reason }` (policy `orders:write`, idempotency required) asks `states.check`, then in one `data.batch` updates the order (with a `version_is` precondition), appends an `order_transitions` row and an `order_changes` row. A disallowed pair is `conflict` and writes nothing. A stale version surfaces as `conflict` with `details.reason` equal to `stale_version`.

Every order update goes through one function, `applyOrderChange`. The change ledger is append-only and keyed by `(order_id, seq)`, where `seq` equals the order row version after the change, so values are gapless. The first change row (`seq` 1, kind `placed`) is written right after the order insert; a crash between those steps is repaired on retry by calling `initialChange` once.

## Payment Ledger and Capture Timing

Payments are a ledger of rows with `kind` (`authorization`, `capture`, `refund`, `void`), `tender`, `provider`, `amount`, `status` and `provider_ref`. An order may hold rows from several providers, one tender each. Only rows with status `succeeded` count toward totals. For every tender, captured never exceeds authorized, refunded never exceeds captured, and a voided tender is never captured; an operation that would break this is `bad_input` before any provider is called. The [Payment ledger](../payment-ledger.md) guide explains tenders, the split rule and authorize-all-or-void-all.

Store settings (changed through the host settings route):

| Key | Values | Default | Effect |
|-----|--------|---------|--------|
| `mode` | `test`, `live` | `test` | Selects the order number series and sets `test_mode` on every payment `createSession` call. Switching modes does not change existing orders. |
| `capture_mode` | `automatic`, `on_fulfillment`, `manual` | `automatic` | When money is captured. |

- **automatic** — capture each tender through the payment slot right after placement, keyed by the attempt id and the tender. On failure the order stays `open` / `authorized`, a failed capture row is written, and `payment.capture_failed` is emitted.
- **manual** — wait for `POST /orders/:id/capture` (optional `amount` for a partial capture, filled from the first tender to the last).
- **on_fulfillment** — capture when the fulfillment dimension first reaches `fulfilled` or `shipped`.

`POST /orders/:id/refund` (policy `orders:write`, idempotency required) takes `{ amount, payment_id? }`. With `payment_id` (any ledger row of the order) the refund stays on that row's tender; without it the amount is taken from the last tender back to the first. Each tender share calls the payment slot `refund` with `refund_key` equal to the Idempotency-Key plus `:` and the tender number, writes one ledger row per share, moves payment to `partially_refunded` or `refunded`, and records an audit entry. If a share fails, the shares already refunded stay and the same key is then `conflict`; send a new key for the rest. Provider payloads are never stored in the ledger.

`GET /orders/:id/payments` (policy `orders:read`) returns the ledger rows as `items` and a `summary` with the authorized, captured, refunded and voided totals, overall and per tender, as minor-unit strings.

## Pending Orders and Payment Events

When the payment slot `authorize` (or a retry `getStatus`) answers `pending`, checkout:

1. Calls inventory `extend_hold` for the attempt with kind `pending` (default hold length 3 days, from the inventory setting `hold_pending_seconds`).
2. Creates the order with order state `pending` and payment state `not_paid`.
3. Writes an `authorization` ledger row with status `pending`.
4. Does not commit the hold, does not capture, and does not emit `order.placed`.

The stock stay held until the provider resolves. The host service `payment_event` (no HTTP route) takes `{ provider, provider_ref, status }` where `status` is `authorized`, `captured`, or `failed`:

- `authorized` or `captured` opens the order (`open` plus the matching payment state), marks the authorization succeeded, optionally inserts a capture row, and commits the hold.
- `failed` cancels the order, marks payment `failed`, and releases the hold.
- A repeated event is a no-op. An unknown `provider_ref` is `not_found`.

No event announces that a pending order later opened. Consumers that need the opening read the order state. The payment provider may emit `payment.status_changed` with only `session_id` and `status`; there is no `order.opened` event.

Checkout retries for the same attempt id call `getStatus` on the recorded session before `authorize` or `capture` again. When the provider already holds the funds, the saga finalizes the order without a second charge.

Orders also subscribes to `payment.status_changed`. An `authorized` or `captured` event for a pending order applies the same outcome as `payment_event`, and a `declined` or `canceled` event cancels it. Attempt states, the start and complete routes, the automatic undo of a payment and how provider events finish an open attempt are described in [Checkout under retries, webhooks and crashes](../checkout-races.md).

## Number Series and Test Mode

Each placed order draws a customer-facing number from a per-store series: `order` in live mode and `order_test` in test mode. Allocation uses `numbers.allocate` with the checkout attempt id as the document id, so a retry returns the same number and creates no gap. The call runs immediately before the order write (allocation cannot join a data batch). The order row stores `number`, `series`, `placed_at` and `is_test`; drafts and rows that are not yet placed keep `number` and `placed_at` null. Uniqueness is on `(series, number)`, so the same formatted value can exist in both series, and null numbers do not collide.

`POST /orders/purge-test` (policy `orders:purge`, idempotency required) takes `{ confirm: "purge test orders" }` and deletes only rows with `is_test` true — orders, lines, payments, transitions, changes and attempts — in batches of at most 100 orders per call. Each deleted number is voided through `numbers.void` (keyed by the attempt id the number was allocated for); issued rows stay in the series and are never reissued or deleted. A wrong confirm phrase is `bad_input` and deletes nothing. Live orders are untouched. The purge writes one audit entry with the counts.

## Staff Drafts

`POST /orders/draft` (policy `orders:write`, idempotency required) with `{ cart_id }` snapshots the cart and writes an order in state `draft` with its lines and a `draft_created` change. The draft has no number, no stock reservation and no payment row. `POST /orders/:id/convert` (same policy, idempotency required) with `{ payment: { provider, token } }` reserves stock, authorizes payment, allocates a number and moves the order from `draft` to `open` through the validated transition. A short stock line is `conflict` and leaves the draft unchanged. Converting a non-draft order is `conflict`; the same idempotency key twice returns the same result. `DELETE /orders/:id` removes a draft and its child rows; any other state is `conflict`.

## Try It

With PostgreSQL 18 available and `PG_TEST_URL` plus `PG_PLUGIN_BUNDLE` set (the same values the runtime e2e suite uses), run:

```bash
npm run test:e2e -w @stallforge/runtime
```

That suite includes `orders.e2e.test.mjs`, which proves checkout states and ledgers, pending payment with `payment_event`, the three capture modes, refunds, test-mode purge, and draft conversion on PostgreSQL. `payments.e2e.test.mjs` proves two providers on one order, the void when a later tender is declined, and a refund that spans both tenders.

See also [Cart](cart.md) for the priced snapshot drafts and checkout use, and [Start here](../start-here.md) for running the local suite.
