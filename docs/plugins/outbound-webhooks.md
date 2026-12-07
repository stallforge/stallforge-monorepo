---
title: Outbound webhooks
section: Plugins
order: 85
---

# Outbound Webhooks

The `outbound-webhooks` plugin subscribes to store events, builds signed JSON envelopes with allow-listed payloads, and delivers them to HTTPS endpoints you configure. Delivery runs through the host job scheduler and the host dynamic network guard.

## Subscribed Events and Allow-Listed Payloads

The plugin subscribes to three catalogued events and copies only allow-listed fields into `webhook_deliveries` before sending:

| Event | Stored and Sent `data` Fields |
| --- | --- |
| `order.placed` | `order_id` |
| `payment.refunded` | `session_id`, `refund_key`, `amount` |
| `payment.dispute_opened` | `session_id` |

When an endpoint is disabled automatically, the plugin emits `webhook.endpoint_disabled` with `{ endpoint_id, reason }`.

## Manage Endpoints and Deliveries

All plugin routes mount under `/plugins/outbound-webhooks`. Mutating routes require an `Idempotency-Key` header.

| Method | Path | Policy | Notes |
| --- | --- | --- | --- |
| `POST` | `/endpoints` | `webhooks:write` | Register up to 50 endpoints per store |
| `GET` | `/endpoints` | `webhooks:read` | Paginate endpoints with `limit` and `cursor` |
| `PUT` | `/endpoints/:id` | `webhooks:write` | Update `url`, `event_types`, or `description` using `expected_version` |
| `DELETE` | `/endpoints/:id` | `webhooks:write` | Remove an endpoint; queued rows end `canceled` on next run |
| `POST` | `/endpoints/:id/enable` | `webhooks:write` | Re-enable an endpoint and move `held` rows back to `pending` in batches of 50 |
| `GET` | `/deliveries` | `webhooks:read` | Filter by `endpoint_id` and `status`, ordered newest first |
| `POST` | `/deliveries/:id/replay` | `webhooks:write` | Create a new `pending` delivery row (`replay_n` incremented) from a finished row |

Configure signing and delivery behavior through plugin settings:

| Key | Type | Default | Purpose |
| --- | --- | --- | --- |
| `signing_secret` | `secret` | none | Current HMAC-SHA256 signing key (required before deliveries send) |
| `signing_secret_previous` | `secret` | none | Previous signing key included during key rotation |
| `previous_valid_until` | `string` | none | ISO 8601 timestamp until which `signing_secret_previous` is sent |
| `envelope_tenant_id` | `string` | none | Value placed in `tenant_id` on each envelope |
| `envelope_store_id` | `string` | none | Value placed in `store_id` on each envelope |
| `delivery_timeout_ms` | `number` | `5000` | Per-request timeout clamped between `1000` and `30000` ms |
| `retention_days` | `number` | `30` | Days to retain finished delivery rows before `purgeJob` deletes them (1 to 3650) |

## Envelope Structure and Ordering

Each `POST` body is JSON with these top-level fields:

```json
{
  "id": "evt_0123456789abcdef0123456789abcdef",
  "type": "order.placed",
  "time": "2026-12-07T12:00:00.000Z",
  "data": { "order_id": "ord_123" },
  "tenant_id": "ten_1",
  "store_id": "sto_1",
  "api_version": "1",
  "sequence_number": 1
}
```

Delivery is at-least-once. Deduplicate received webhooks in your consumer using the `Webhook-Id` header (equal to `envelope.id`). Ordering is not guaranteed; use `sequence_number` per endpoint to order updates when retries or replays arrive out of order.

## Verify Webhook Signatures

Every request includes four headers:

- `Webhook-Id`: Stable event identifier (`evt_<prefix>`).
- `Webhook-Delivery`: Unique ID of the `webhook_deliveries` row.
- `Webhook-Timestamp`: Unix epoch seconds when the attempt was signed.
- `Webhook-Signature`: One or more comma-separated `v1=<hex>` HMAC-SHA256 digests.

To verify a request in your receiver:

1. Read the raw UTF-8 request body without re-formatting JSON.
2. Parse `Webhook-Timestamp` and reject timestamps outside your tolerance window (for example older than 300 seconds) to limit captured-delivery replay.
3. Construct the signed string as `timestamp + "." + raw_body`.
4. Compute HMAC-SHA256 using your shared signing secret and compare against every `v1=` entry in `Webhook-Signature` using a constant-time comparison.

During secret rotation, set `signing_secret_previous` to the outgoing secret, set `previous_valid_until` to a future ISO timestamp, and update `signing_secret`. Until `previous_valid_until` passes, `Webhook-Signature` carries both `v1=<current>,v1=<previous>`.

## Retries, Dead-Letter, Replay, and Retention

The `deliver-webhooks` job runs every 10 seconds under the host job tick lock (tested in `packages/runtime/test/host/jobs-tick.test.mjs`) and claims each due row with a 60-second lease so crashed attempts recover automatically.

- **Success:** Any HTTP `2xx` status marks the delivery `delivered`.
- **Retries:** Any `3xx`, `4xx`, `5xx`, `network_timeout`, or `network_failed` schedules a retry without following redirects. Wait intervals after attempts 1 through 7 are `1`, `5`, `15`, `60`, `180`, `360`, and `720` minutes (1341 minutes total backoff).
- **Dead-letter and disable:** After attempt 8 fails, the row becomes `dead_letter`, the endpoint becomes inactive (`disabled_reason: "delivery_dead_lettered"`), the plugin emits `webhook.endpoint_disabled`, and remaining pending deliveries for that endpoint move to `held`.
- **Last error safety:** `last_error` records only a short machine code (such as `http_500` or `network_timeout`) and never stores response bodies.
- **Re-enable and replay:** Call `POST /endpoints/:id/enable` to reactivate an endpoint and release `held` rows back to `pending`. Call `POST /deliveries/:id/replay` on a finished row (`delivered`, `dead_letter`, `blocked`, or `canceled`) to queue a fresh attempt with a higher `replay_n` and `sequence_number` while keeping the original row intact.
- **Purge:** The daily `purge-deliveries` job deletes finished rows older than `retention_days` in batches of 50 per status.

## Registration-Time URL Checks

When you create or update an endpoint, `src/urls.ts` runs early validation to give clear input errors:

- Requires `https://`, length at most 2048 characters, no username or password, and an empty port or `443` or `8443`.
- Rejects raw IPv4 and IPv6 literals (including decimal, hex, and IPv4-mapped spellings).
- Rejects `localhost`, single-label names, numeric TLDs, and local suffixes (`.local`, `.localhost`, `.internal`, `.localdomain`, `.home.arpa`, `.lan`).

These checks validate syntax at registration time only. They cannot inspect DNS resolution and do not protect delivery on their own.

## What Protects Delivery

Runtime SSRF and DNS rebinding protection lives in the host network egress guard (`network:fetch_dynamic`), not in plugin code. At delivery time, the host guard resolves the hostname once, refuses private, loopback, link-local, documentation, or reserved IPv4/IPv6 ranges, pins the TCP connection to the validated address, enforces HTTPS and size/time limits, and refuses redirects.

The `outbound-webhooks` plugin only reacts to refusals from the host network guard: on `network_address_denied`, `network_domain_denied`, or `bad_url`, the delivery immediately becomes `blocked` without retries, the endpoint is disabled, and `webhook.endpoint_disabled` is emitted.
