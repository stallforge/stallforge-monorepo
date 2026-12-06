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
