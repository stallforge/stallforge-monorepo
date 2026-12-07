# Outbound webhook endpoint disabled event

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: event catalog

## Summary

Adds the `webhook.endpoint_disabled` event to `packages/contracts/event-catalog.json`. The outbound webhooks plugin emits this event when it automatically disables an endpoint after deliveries exhaust all retry attempts or when the host network guard refuses the target URL or address.

## Motivation

Operators and monitoring plugins need a structured notification when an outbound webhook endpoint stops receiving deliveries without manual intervention. Without a catalogued event, the auto-disable transition is visible only in plugin tables and audit logs, so downstream notification or alerting integrations cannot subscribe to it through the event bus.

## Detailed design

- Event name: `webhook.endpoint_disabled`
- `slot`: `null`
- `status`: `experimental`
- `description`: `"An outbound webhook endpoint was disabled after repeated failure or a refused address"`
- `payload_schema`:
  - `type`: `"object"`
  - `additionalProperties`: `false`
  - `required`: `["endpoint_id", "reason"]`
  - `properties`:
    - `endpoint_id`: string (`minLength: 1`, `maxLength: 200`)
    - `reason`: string (`minLength: 1`, `maxLength: 200`)

### Files

- `packages/contracts/rfc/0018-webhook-endpoint-disabled-event.md`
- `packages/contracts/event-catalog.json`
- `packages/contracts/public-surface.json`

## Breaking change

No. Adding a new event to `event-catalog.json` before 1.0 changes the catalog file hash in `public-surface.json` without removing or modifying any existing event.

## Migration notes

Plugins or consumers subscribing to `webhook.endpoint_disabled` declare it under `events.subscribes` and expect `{ endpoint_id, reason }`.

## Alternatives

1. **Audit log only.** Rejected: audit records are not routable through `sdk.events.on` for notification plugins or alert listeners.
2. **Include full endpoint URL or response error body in the payload.** Rejected: URLs may reveal internal paths and response bodies may echo sensitive text; emitting only `endpoint_id` and a machine reason code avoids leaks.

## Discussion period

Accepted before the first public release as part of the core outbound webhooks specification; the 14-day breaking-change discussion window does not yet apply.
