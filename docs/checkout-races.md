---
title: Checkout Under Retries, Webhooks and Crashes
section: Guides
order: 30
---

# Checkout Under Retries, Webhooks and Crashes

A checkout hits the network at its worst when clients retry, payment providers redeliver webhooks, and processes stop mid-request. This page explains the guards that keep repeated or interrupted steps from changing state twice. See [Payment Ledger](payment-ledger.md) for how money moves across tenders.

## Checkout Attempts

Every checkout creates a row in the orders plugin's `checkout_attempts` table keyed by `attempt_id`, which equals the checkout request's `Idempotency-Key`. Because that row records exact progress, any retrying caller can resume safely:

| State | Meaning |
| --- | --- |
| `started` | The row exists before pricing or stock holds begin. |
| `session_open` | The cart is priced, `amount` and `currency` are stored, stock is held, and a provider session is open with any public `client` data saved for the storefront. |
| `authorized` | Every tender holds funds, with `provider_ref` and `payment_status` stored on the row. |
| `placed` | The order exists and `order_id` points to it. |
| `failed` | The attempt ended and `error_code` records why; repeating the request returns that same error. |
| `abandoned` | The provider session remained unpaid past its lifetime and reconciliation released the stock hold. |

## How Start and Complete Work

Browser checkout runs in two phases:

- **Start** (`POST /plugins/orders/store/checkout/start`, body `{ cart_id, payment: { provider } }`, requiring `Idempotency-Key`) prices the cart, saves the expected amount, holds stock, and opens the provider session. It returns the attempt id, state, provider `client` map, amount, and currency. Repeating start returns the stored attempt without opening a second session, while reusing the same `Idempotency-Key` for a different cart returns `conflict`.
- **Complete** (`POST /plugins/orders/store/checkout/complete`, body `{ attempt_id, payment: { token?, provider_payload? } }`, requiring `Idempotency-Key`) forwards the browser's payment proof to the provider's `authorize` handler. `provider_payload` accepts only a flat object of strings up to 4 KiB and is never stored or logged (`payload_too_large` above 4 KiB and `bad_input` for non-string values, both before calling the provider). Placing the order returns HTTP 201 with public order fields; an open payment returns HTTP 202 with `state` equal to `session_open`, `status`, `code`, and `redirect_url`.

Single-call `POST /plugins/orders/store/checkout` and staff `POST /plugins/orders/checkout` run both phases in one request, and multi-tender split payments are available only on those single-call routes.

## Where Authorization Is Recorded

Right after `authorize` confirms held funds, the attempt transitions to `authorized` and records `provider_ref` in a single update before any other step runs. If a process stops right after authorization, the next caller checks `getStatus` on the provider and finishes placement without calling `authorize` again.

From `authorized`, completion performs three checks in order:

1. Compares the provider's reported amount and currency against the stored start amount and current cart total, failing with `amount_mismatch` on any difference.
2. Extends the stock hold or re-reserves once under key `<attempt id>:hold` (`hold_id`), failing with `hold_expired` if stock is no longer available.
3. Places the order, commits the hold, and emits `order.placed`, claiming the attempt's `emitted` flag with a versioned update so concurrent finishers announce the order once.

`amount_mismatch` and `hold_expired` surface to callers as `conflict` with `details.reason`.

A decline with code `card_declined` or no code ends the attempt. Any other decline code (such as an unverified signature) leaves the attempt open so a forged or stale callback cannot cancel an in-flight payment.

## Automatic Undo

When an attempt fails after a provider holds funds, checkout undoes each tender automatically:

1. Calls `voidPayment`.
2. If the provider returns `not_supported` or the payment is already captured, calls `capture` for the authorized amount (skipping if already captured) and then `refund` with `refund_key` set to `undo-refund:<attempt id>:<tender number>`.

Each undo step claims a `pending` row in `payments` under `op_key` set to `undo-<step>:<attempt id>:<tender number>` before calling the provider. Only the claimant calls the provider; concurrent callers wait for that row to settle, while the attempt stores `undo_reason` so nobody places the order concurrently. Failed undo steps write a `failed` ledger row and emit `payment.undo_failed` (`attempt_id`, `tender`, `provider`, `step`, and `code`), leaving `undo_reason` set so retries and reconciliation check `getStatus` first and complete any remaining undo steps before releasing the hold and marking the attempt `failed`.

## Checkout Reconciliation

The orders job `reconcile-checkouts` runs every 60 seconds to finish stalled checkouts. Each run processes up to 100 `authorized` or `session_open` attempts older than `reconcile_after_seconds` (default 120 seconds):

- `authorized` attempts run through completion to place the order, or undo payment and release stock when amounts mismatch or stock expired, including finishing interrupted undos.
- `session_open` attempts check `getStatus` on the provider. If `authorized` or `captured`, reconciliation advances and finishes the attempt; if `declined` or `canceled`, it marks the attempt `failed` and releases stock; if `created` or `requires_action` older than the 30-minute session lifetime, it marks the attempt `abandoned` and releases stock.
- Completed attempts (`placed`, `failed`, `abandoned`) are left untouched.
- Any attempt that cannot be resolved writes `plugin.orders.reconcile_failed` to the audit log with the error code and retries on the next run.

Tests can invoke the same logic via the `reconcile_checkouts` service with an optional `now` ISO timestamp.

## Three Checkout Races

Three race conditions are verified on PostgreSQL using a controllable payment fixture whose `authorize` waits on a gate:

| Race | Scenario | Outcome |
| --- | --- | --- |
| Webhook arrives before browser returns | Browser complete waits inside `authorize` while the signed webhook finishes the attempt, then the browser request returns. | Exactly one order, one authorization ledger row, one `order.placed` event, and the same order returned to the browser. |
| Stock hold expires during authorization | While `authorize` runs, the hold expires and another cart claims the last unit. | No order is placed, the payment is voided (or captured and refunded), and the second cart keeps the stock. |
| Process killed after authorization | A process records authorization and receives `SIGKILL` before placing the order; after restart, reconciliation runs. | Either one order if stock re-reserves, or no order and a voided payment if stock is gone. |

## Webhook Signature and Replay Rules

Because webhooks are public routes, payment plugins verify authenticity before mutating state:

- Verify an HMAC-SHA256 signature over the raw request payload using `sdk.crypto.hmac` (naming a secret setting) and `sdk.crypto.compare`; reject missing or invalid signatures without changing state.
- Reject stale webhook timestamps according to the provider's tolerance window (five minutes in the test fixture).
- Persist duplicate protection and state updates atomically in one `data.batch` with a `row_absent` precondition on the provider event id.

## Run the Race Tests

Run the checkout race tests with PostgreSQL configured:

```sh
npm run test:races
```

Set `PG_TEST_URL` and `PG_PLUGIN_BUNDLE` as shown in [Start Here](start-here.md). The race tests run one file at a time because each relies on per-kernel timing; without PostgreSQL they report as skipped (not run), which never counts as passed. `npm run test:e2e` runs them after the other end-to-end tests.

## Provider Payment Events

Payment providers emit `payment.status_changed` with only `session_id` and `status`. The orders plugin subscribes to it and processes each delivery safely:

- Ignores unknown sessions (recording an audit entry if funds were reportedly held).
- Calls `getStatus` on the provider before claiming anything, ignoring events not backed by the provider's stored status.
- Claims `<provider>:<session id>:<status>` via `sdk.inbound.once` so duplicates change nothing.
- Completes open attempts on `authorized` or `captured` (ignoring declines on open attempts), and opens or cancels `pending` orders as described in [Orders](plugins/orders.md#pending-orders-and-payment-events).

Only single-tender attempts record a top-level `session_id`; split-tender attempts and draft conversions resolve through their own requests.

## Once-Only Inbound Events

Plugins handling webhooks can claim each provider event id once with `sdk.inbound.once`:

```js
const { first } = await ctx.sdk.inbound.once({ event_id: event.id });
if (!first && (await alreadyApplied(ctx, event.id))) return { status: 200, body_text: 'already handled' };
```

Follow these rules when claiming inbound events:

- The first call returns `{ first: true }`, and concurrent or repeated calls with the same id return `{ first: false }`.
- Claims scope to the store and caller source (`plugin:<name>`), never colliding across plugins, stores, or core claims.
- `event_id` must be 1 to 200 characters with no extra fields (`bad_input` otherwise), and your manifest must declare `inbound:use`.
- Host housekeeping purges claims after seven days.

Keep `sdk.inbound.once` alongside the [Payment Slot](slots/payment.md) `data.batch` `row_absent` check so duplicate deliveries never double-apply:

1. Verify the signature and reject bad signatures with HTTP 400.
2. Claim `sdk.inbound.once` and acknowledge repeats only when your own table already holds the event id.
3. Commit the event id plus session change in one batch with `row_absent`.

The test kit's fake host implements `sdk.inbound.once` identically so plugin tests can verify duplicate webhook handling offline.
