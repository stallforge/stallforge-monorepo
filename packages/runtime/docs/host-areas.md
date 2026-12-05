# Host areas

Plugins reach the kernel only through the SDK facade. Every call is checked against the manifest capabilities on the host as well as in the facade. None of this is a sandbox: a plugin that blocks the event loop or never returns is handled by the kernel guard (see [trust-and-containment.md](trust-and-containment.md)), not by these areas.

## The nineteen methods

| SDK method                                                                          | Host area       |
| ----------------------------------------------------------------------------------- | --------------- |
| `data.get` / `list` / `insert` / `insert_if_absent` / `update` / `delete` / `batch` | Data backend    |
| `settings.get`                                                                      | Settings (read) |
| `crypto.hmac` / `sha256` / `randomBytes` / `compare`                                | Crypto          |
| `audit.record`                                                                      | Audit           |
| `events.emit` / `events.on`                                                         | Events          |
| `jobs.register` / `jobs.cancel`                                                     | Jobs            |
| `network.fetch`                                                                     | Network         |
| `i18n.translate`                                                                    | i18n            |

## Data API (SQLite)

Plugins use seven brokered operations only. There is no raw SQL and no open transaction for plugins. The host injects the scope on every statement. Day one uses platform scope (`tenant` and `store` both null), stored as null `tenant_id` / `store_id` columns and scope key `platform`. A later commerce stage can pass string tenant and store ids through `host.setScope`.

Timestamps of type `timestamp_iso` are stored as UTC text with six fractional digits so text order matches time order. The in-memory contracts reference store keeps the spelling it was given; conformance cases compare instants, not spellings. JSON columns cannot be filtered or sorted (`bad_input`, reason `json_not_comparable`).

A second backend implements the same seam (`declare`, `execute`, `rowCount`, `close`) and runs `test/data/conformance.mjs`.

## Secrets and settings

Secret settings are write-only for plugins: `settings.get` refuses them. Crypto and network placeholders read secrets from the vault inside the host. Outbound answers that echo a secret come back with `[redacted]`. Secret values are never written to logs or audit details by these areas.

## Outbound HTTP

Calls go only to domains listed in the plugin manifest. Production uses https only; loopback http is allowed only when a test kernel passes `network: { allowLoopback: true }` to the loader adapter. Private addresses are refused on the literal host and on resolved addresses. Redirects are not followed. Bodies are capped at 1 MiB and calls at 30 seconds. A rebinding race remains between the address check and the platform fetch; the declared domain list is the control that carries the weight.

## Events

Explicit subscribers (`events.on`) receive the payload in the named handler. Plugins that claim the `event-subscriber` slot receive every catalogued event (and uncatalogued names they listed) as `{ name, payload, source, emitted_at }` through `handleEvent`, except their own emissions. Catalogued payloads are validated against the catalog schema. Nested emits from handlers stop at depth four. Plugins that claim `audit-sink` receive audit entries after commit and never their own rows. One failing subscriber does not stop the others.

## Jobs

Declared jobs run on host-owned timers (interval or five-field cron in UTC). A job never overlaps itself. Timers never keep the process alive. Detach and shutdown clear every timer for that plugin. Job run state is in memory only and is re-armed at every boot from the manifest.

## Inbound webhooks

`POST /webhooks/:plugin/:name` is public on the system and commerce stages, rate-limited, and size-capped at 1 MiB. Handlers receive lower-case headers (cookies withheld) and the exact raw bytes as text and base64. Query strings are refused. Unknown receivers answer 404; a bad handler answer becomes 502 without repeating the plugin text. Plugins load at boot only.
