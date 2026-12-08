# Cart updated and low stock events

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: event catalog

## Summary

Two catalog entries, `cart.updated` and `stock.low`.

## Motivation

An abandoned-cart plugin cannot react until the cart announces edits, and a merchant cannot be told that stock is low until the core says so. Both need validated payload shapes because event payloads persist in the outbox.

## Detailed design

Two entries are added to `packages/contracts/event-catalog.json`, each with `"slot": null`, `"status": "experimental"`, and `additionalProperties: false`.

### `cart.updated`

Payload: `{ cart_id, change, has_email, customer_id? }`.

- `change` is one of `created`, `lines`, `contact`, `addresses`, `shipping`, `adjustments`, `merged`.
- String fields are bounded at 200 characters.
- Payloads persist in the outbox and so carry ids and a boolean only; a subscriber that needs the email calls the cart service `get_cart_contact`.

### `stock.low`

Payload: `{ variant_id, available, threshold }` where `available` is the total across locations (an integer, negative when backorders are open) and `threshold` is an integer of 0 or more.

Firing rule: the event is emitted when the total falls from above the threshold to at or below it, and re-arms only after the total rises above the threshold.

## Breaking change

No. Two additions to a closed list; the list is stable, so the file hash changes and the changelog carries a note.

## Migration notes

Plugins that emit or subscribe list the event in `events.emits` or `events.subscribes`. Existing plugins need no change.

## Alternatives

1. Put the email in `cart.updated`. Rejected: the outbox keeps payloads and an email is personal data.
2. Fire `stock.low` on every stock change while below the threshold. Rejected: that floods subscribers; the crossing rule is enough.

## Discussion period

Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply.
