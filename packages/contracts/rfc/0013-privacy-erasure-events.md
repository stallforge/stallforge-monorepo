# Privacy erasure and shipping events in the event catalog

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: event catalog

## Summary

Adds four entries to `packages/contracts/event-catalog.json`: three for event-driven customer data erasure (`privacy.erasure_requested`, `privacy.erasure_completed`, `customer.deletion_requested`) and `order.shipped` with its optional carrier and tracking fields.

## Motivation

Customer data lives in more than one plugin (customer profiles and addresses, customer accounts, orders, notifications), and each plugin owns only its own tables. Erasure cannot walk across another plugin's tables or hard-code plugin names. A catalogued event flow lets each plugin that holds personal data anonymize only its own rows and report completion under validated payload schemas. Likewise, the fulfillment and notification plugins need one validated payload shape for `order.shipped`.

## Detailed design

Four entries are added to `packages/contracts/event-catalog.json`, each with `"slot": null`, `"status": "experimental"`, and `additionalProperties: false`.

### Erasure flow events

1. `customer.deletion_requested`
   - Required properties:
     - `customer_id`: string (`minLength: 1`, `maxLength: 200`)
     - `requested_at`: ISO 8601 UTC instant (`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,16}Z$`)
   - Optional property:
     - `email_hash`: string (`^[0-9a-f]{64}$`)

2. `privacy.erasure_requested`
   - Required properties:
     - `request_id`: string (`minLength: 1`, `maxLength: 200`)
     - `customer_id`: string (`minLength: 1`, `maxLength: 200`)
   - Optional property:
     - `email_hash`: string (`^[0-9a-f]{64}$`)

3. `privacy.erasure_completed`
   - Required properties:
     - `request_id`: string (`minLength: 1`, `maxLength: 200`)
     - `plugin`: string matching the manifest name pattern (`^[a-z][a-z0-9-]{0,62}$`)

The flow works in prose as follows: the customer-accounts plugin emits `customer.deletion_requested`; the privacy plugin turns it into a request and emits `privacy.erasure_requested`; each plugin that holds personal data subscribes, anonymizes its own tables idempotently, and emits `privacy.erasure_completed` with its own manifest name; the privacy plugin completes the request only when every plugin in its `expected_erasure_plugins` setting has reported.

Because event payloads persist in the outbox, payloads carry identifiers and at most the email hash, never an email address or a name. `email_hash` is the lowercase hexadecimal SHA-256 of the lowercased, trimmed email address of the customer (computed via the SDK call `crypto.sha256`), so a plugin can find guest rows that carry the same address without the address itself travelling in an event. An unsalted hash of an email address can be guessed by anyone who holds a candidate list, so it is pseudonymous data, not anonymous data; it is treated as personal data in storage and in the outbox, and it is optional because a request for a customer with no known address omits it.

### Shipping event

4. `order.shipped`
   - Required property: `order_id` (`minLength: 1`, `maxLength: 500`)
   - Optional properties: `fulfillment_id`, `tracking_number`, `carrier`, `tracking_url` (each string with `minLength: 1`, `maxLength: 500`)

The fields carry delivery data only, never a recipient address or a person's name, so the fulfillment plugin (which emits it) and the notification plugin (which reads it) share one validated shape.

### Files

- `packages/contracts/rfc/0013-privacy-erasure-events.md`
- `packages/contracts/event-catalog.json`
- `packages/contracts/public-surface.json`
- `packages/contracts/CHANGELOG.md`
- `packages/contracts/test/event-catalog-privacy.test.mjs`

## Breaking change

No. These are additions to a closed list; because `event-catalog.json` is listed in `STABLE_FILES`, its hash in `public-surface.json` updates and `packages/contracts/CHANGELOG.md` carries a note.

## Migration notes

Existing plugins need no change. Plugins that want to take part in erasure list `privacy.erasure_requested` under `events.subscribes` and `privacy.erasure_completed` under `events.emits`.

## Alternatives

1. **Cross-plugin table walk or hard-coded service calls from privacy.** Rejected: plugins only access their own tables (`data:own`), and hard-coding plugin names couples the privacy plugin to every data owner.
2. **Pass the raw email address in erasure payloads.** Rejected: outbox rows persist after dispatch, so storing plain email addresses in event payloads increases personal data exposure.

## Discussion period

Accepted by the owner on 2026-12-07 before the first public release; the 14-day breaking-change discussion window does not yet apply.
