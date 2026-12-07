# Invoicing document events

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: event catalog

## Summary

Four catalog entries for the optional invoicing plugin: `invoice.issued`, `invoice.voided`, `credit_note.issued` and `credit_note.voided`. Each payload carries only the document id, order id, series name and issued number so a subscriber can load the document through a plugin service and never receives money values, addresses or email from the event.

## Motivation

Staff and notification plugins need a stable signal when an invoice or credit note is numbered or voided. Putting identifiers only in the event keeps personal data and money out of the bus; the document itself remains the source of truth for totals and addresses.

## Detailed design

Add four experimental entries to `event-catalog.json`, each with the same payload schema:

- `document_id` (string, 1 to 200)
- `order_id` (string, 1 to 200)
- `series` (string, 1 to 64)
- `number` (string, 1 to 100)

No money value, address or email is allowed (`additionalProperties: false`). Events are emitted after the document write commits through the transactional outbox; a lost emit never loses the document row. Subscribers that need document content call the invoicing plugin's services.

## Breaking change

No. The change is additive catalog entries only.

## Migration notes

None. Existing plugins need no change. A plugin that reacts to invoicing lists the new event names under `events.subscribes`.

## Alternatives

Carrying totals or buyer contact on the event was rejected because those fields are personal or monetary and belong on the stored document, not on the bus.

## Discussion period

Accepted on 2026-12-07 with the invoicing plugin decisions. No further discussion period.
