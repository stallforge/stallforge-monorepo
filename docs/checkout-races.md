---
title: Checkout Under Retries, Webhooks and Crashes
section: Guides
order: 30
---

# Checkout Under Retries, Webhooks and Crashes

A checkout meets the network at its worst: clients retry, payment providers send the same webhook more than once,
and a process can stop halfway through a request. This page explains the guards Stallforge puts in place so a
repeated or interrupted step never changes anything twice. How money moves between tenders is on the
[Payment ledger](payment-ledger.md) page.

## Checkout Attempts

Every checkout is a row in the orders plugin's `checkout_attempts` table, keyed by the attempt id: the
Idempotency-Key of the checkout request. The row is the only record of how far the checkout got, so any caller
can pick it up where another one stopped.

| State | Meaning |
|-------|---------|
| `started` | The row exists; nothing is priced or held yet. |
| `session_open` | The cart is priced, the expected `amount` and `currency` are stored, the stock is held, and a provider session is open. The `client` value the provider returned (for example a publishable key id) is stored for the storefront. |
| `authorized` | Every tender holds funds. The provider reference (`provider_ref`) and the provider's answer (`payment_status`) are on the row. |
| `placed` | The order exists; `order_id` points at it. |
| `failed` | The attempt ended; `error_code` says why. Repeating the request answers the same error. |
| `abandoned` | Marked as left unfinished; it can still be completed. |

A checkout runs in two halves:

- **Start** (`POST /plugins/orders/store/checkout/start`, body `{ cart_id, payment: { provider } }`) prices the
  cart, stores the amount, holds the stock and opens the provider session. It answers the attempt id, the state,
  the provider's `client` value, the amount and the currency. A repeated start answers the stored attempt and opens
  no second session; the same attempt id for another cart is `conflict`.
- **Complete** (`POST /plugins/orders/store/checkout/complete`, body
  `{ attempt_id, payment: { token?, provider_payload? } }`) sends the browser's payment proof to the provider's
  `authorize`. `provider_payload` is an object of strings of at most 4 KiB, passed to the provider unchanged and
  never stored or logged; a larger one is `payload_too_large` and one with a value that is not a string is
  `bad_input`, both before any provider call. A placed order answers 201 with the public order fields. A payment
  that is still open answers 202 with `state: "session_open"` and the provider's `status`, `code` and
  `redirect_url`.

The single-call `POST /plugins/orders/store/checkout` (and the staff `POST /plugins/orders/checkout`) runs both
halves in one request; several tenders are only possible there.

### Where the Authorization Is Recorded

The first write after the provider answers `authorize` with funds held moves the attempt to `authorized` and stores
the provider reference in the same update. Nothing else happens before that write. A process that stops right
after it leaves a row that says, on its own, that the provider holds money for this attempt; the next caller
reads the stored status from the provider with `getStatus` and finishes the order without calling `authorize`
again.

From `authorized`, completion:

1. compares the amount and currency the provider reports with the amount stored at start, and the cart's current
   total with that same amount; any difference ends the attempt `amount_mismatch`;
2. lengthens the stock hold, or, when the hold expired, takes the stock again once under the key
   `<attempt id>:hold` (stored as `hold_id`); stock that cannot be taken again ends the attempt `hold_expired`;
3. places the order, commits the hold and emits `order.placed`, each step once.

`amount_mismatch` and `hold_expired` reach the caller as `conflict` with the reason in `details.reason`.

A decline that is a card decline (code `card_declined` or no code) ends the attempt. A declined answer with any
other code, such as a signature the provider plugin could not verify, leaves the attempt open, so a forged or
stale callback cannot end a checkout that the real payment would complete.

### Automatic Undo

When an attempt ends after the provider already holds funds, the payment is undone without anyone stepping in:

1. **void** the authorization;
2. when the provider answers `not_supported` for void, or the payment is already captured, **capture** the
   authorized amount (skipped when already captured) and then **refund** it, with a refund key derived from the
   attempt and the tender.

Each step is a row in the payments ledger with an `undo-<step>:<attempt>:<tender>` operation key, so a step that
succeeded is never sent twice. The attempt first records the reason (`undo_reason`), which also stops a
concurrent caller from placing the order. When a step fails, the failed row and a `payment.undo_failed` event
(attempt, tender, provider, step and error code; never provider payloads) are written, and the attempt stays
`authorized` with its `undo_reason`. Completing the attempt again, from the browser, a provider event or a
reconciliation pass, runs the remaining steps; once every step succeeds the hold is released and the attempt
ends `failed` with the reason.

## Provider Events

A payment provider plugin verifies its signed webhook, stores the new session status and emits
`payment.status_changed` with only `session_id` and `status`. The orders plugin subscribes to that event:

- It finds the attempt that recorded the session id. An event for a session no attempt owns is ignored, with an
  audit entry when the status says funds are held.
- It reads the provider's stored status back with `getStatus`. An event that the stored status does not back
  changes nothing and takes no claim, so a forged event cannot use up the claim the real one needs.
- It claims the event once with `sdk.inbound.once`, under the id `<provider>:<session id>:<status>`. A repeated
  delivery finds the claim taken and changes nothing.
- For an open attempt, `authorized` or `captured` finishes it through the same completion the browser uses. A
  decline from an event never ends an open attempt; the browser or a reconciliation pass decides.
- For an order placed as `pending`, the stored outcome opens the order (`authorized`, `captured`) or cancels it
  (`declined`, `canceled`), as described for pending orders on the [Orders](plugins/orders.md) page.

The claim is spent before the event is applied. When applying fails after the claim, a redelivery of the same
event is treated as a repeat, and the attempt is finished by a later completion that reads the provider's stored
status instead. Only single-tender attempts record a session id; sessions of split payments and draft orders are
finished by their own requests.

## Once-Only Inbound Events

A payment provider may deliver the same webhook several times: after a timeout, on its own retry schedule, or
because someone replays a captured request. A plugin that handles provider events claims each event id once with
`sdk.inbound.once`:

```js
const { first } = await ctx.sdk.inbound.once({ event_id: event.id });
if (!first && (await alreadyApplied(ctx, event.id))) return { status: 200, body_text: 'already handled' };
```

`alreadyApplied` stands for the plugin's own lookup of the event in its table; the steps below explain why the
plugin looks before it acknowledges a repeat.

- The first call for an event id answers `{ first: true }`. Every later call with the same id answers
  `{ first: false }`, including calls that race the first one: the host stores the claim under a unique key, so
  exactly one of many parallel first calls wins.
- The claim belongs to the calling plugin and the current store. Two plugins that see the same event id, or two
  stores that receive the same id, do not collide. The host records the claim under the source `plugin:<name>`,
  taken from the caller, so a plugin cannot claim or probe another plugin's events, and plugin claims never meet
  the provider-named claims that core code makes.
- `event_id` is a string of 1 to 200 characters. The input holds `event_id` and nothing else; anything else is
  `bad_input`.
- The plugin declares the capability `inbound:use` in its manifest. Without it the call fails with
  `capability_denied`, and the scanner reports the call as an undeclared capability.
- Claims are kept for seven days and then purged by the host's housekeeping.

The claim is the second line of defence. A provider plugin keeps the duplicate check the
[payment slot contract](slots/payment.md) asks for: one `data.batch` call in its own table with a `row_absent`
precondition on the provider event id, so the duplicate check and the state change commit together. A webhook
handler therefore:

1. verifies the signature with `sdk.crypto.hmac`, naming the secret setting, and answers 400 on a mismatch;
2. claims the event with `sdk.inbound.once`; on `first: false` it looks the event up in its own table and
   acknowledges without changing anything when the event is already there;
3. otherwise applies the change in one `data.batch` with the `row_absent` precondition on the event id, and
   acknowledges a `precondition_failed` answer as a repeat.

The lookup in step 2 matters when a handler stops between the claim and the batch: the provider's retry then gets
`first: false`, but the plugin's table shows the change is still missing, so the handler applies it, and the
`row_absent` precondition still keeps that change once-only. The plugin's own table is the record of what was
applied; the shared claim turns away replays and duplicate deliveries before they reach the plugin's data.

The test kit's fake host answers `sdk.inbound.once` the same way, keyed by tenant, store, plugin and event id, so a
plugin's tests can send the same webhook twice and check that the second delivery changes nothing.
