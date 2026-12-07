# Host areas

Plugins reach the kernel only through the SDK facade. Every call is checked against the manifest capabilities on the host as well as in the facade. None of this is a sandbox: a plugin that blocks the event loop or never returns is handled by the kernel guard (see [trust-and-containment.md](trust-and-containment.md)), not by these areas.

## The nineteen methods

| SDK method                                                                                  | Host area       |
| ------------------------------------------------------------------------------------------- | --------------- |
| `data.get` / `list` / `insert` / `insert_if_absent` / `update` / `delete` / `batch`         | Data backend    |
| `settings.get`                                                                              | Settings (read) |
| `crypto.hmac` / `sha256` / `random_bytes` / `compare` / `password_hash` / `password_verify` | Crypto          |
| `audit.record`                                                                              | Audit           |
| `events.emit` / `events.on`                                                                 | Events          |
| `jobs.register` / `jobs.cancel`                                                             | Jobs            |
| `network.fetch`                                                                             | Network         |
| `i18n.translate`                                                                            | i18n            |
| `sessions.issue_customer` / `revoke_customer`                                               | Sessions        |

## Data API (SQLite)

Plugins use seven brokered operations only. There is no raw SQL and no open transaction for plugins. The host injects the scope on every statement. Day one uses platform scope (`tenant` and `store` both null), stored as null `tenant_id` / `store_id` columns and scope key `platform`. A later commerce stage can pass string tenant and store ids through `host.setScope`.

Timestamps of type `timestamp_iso` are stored as UTC text with six fractional digits so text order matches time order. The in-memory contracts reference store keeps the spelling it was given; conformance cases compare instants, not spellings. JSON columns cannot be filtered or sorted (`bad_input`, reason `json_not_comparable`).

A second backend implements the same seam (`declare`, `execute`, `rowCount`, `close`) and runs `test/data/conformance.mjs`.

## Secrets and settings

Secret settings are write-only for plugins: `settings.get` refuses them. Crypto and network placeholders read secrets from the vault inside the host. Outbound answers that echo a secret come back with `[redacted]`. Secret values are never written to logs or audit details by these areas.

## Passwords

`crypto.password_hash` and `crypto.password_verify` require capability `crypto:use` and wrap the runtime password module with exact-key validation. New hashes always use Argon2id (`19456` KiB, `2` passes, `1` lane) and refuse with `unavailable` when `crypto.argon2` is absent instead of writing a weaker hash. Passwords are NFKC-normalized and bounded to `12..128` code points when hashing (`bad_input`, reason `password_policy`) and `1..1024` code points when verifying. Parallel derivations are capped at `4` in process. `crypto.password_verify` accepts imported scrypt hashes (setting `needs_rehash: true` when Argon2id is available) and returns `{ ok: false, needs_rehash: false }` for unreadable or malformed hashes without throwing. The host never stores hashes, logs password attempts, or echoes passwords or hashes in error messages.

## Outbound HTTP

Calls go only to domains listed in the plugin manifest. Production uses https only; loopback http is allowed only when a test kernel passes `network: { allowLoopback: true }` to the loader adapter. Private and reserved addresses are refused on the literal host and on resolved addresses, using the shared guard `isBlockedAddress` in `packages/contracts/src/net/blocked-address.mjs` (the test kit's fake host uses the same guard). Redirects are not followed. Bodies are capped at 1 MiB and calls at 30 seconds. For declared domains a rebinding race remains between the address check and the platform fetch; the declared domain list is the control that carries the weight.

### Dynamic egress

A plugin with capability `network:fetch_dynamic` (which needs `network:fetch`) may call any public https host, for example a webhook URL an operator typed in. Adding the capability changes the capabilities hash, so the operator approves the plugin again. For such a call the host:

- refuses URLs with a user name or password (`bad_input`, reason `bad_url`), literal IP hosts and local names (`localhost`, `.local`, `.internal`) with `network_address_denied`, before any lookup;
- resolves the name once per call and refuses the call when any answer is a blocked address;
- connects to the first checked address through `node:https`, keeping the original name for the `Host` header and the certificate check, so a second lookup cannot move the connection;
- returns a 3xx answer as a status and never follows it; the 1 MiB and 30 second caps hold.

What it does not do: declared domains are not pinned, ports are not restricted, and only the first checked address is tried. A plugin with this capability can send data to any public host; the operator's approval is the control. The plugin child process is a guardrail, not a sandbox. The fake host refuses the same literals and names but does not resolve names, so rebinding is only tested against the real host. The design record is `packages/contracts/rfc/0012-dynamic-network-egress.md`.

### Secrets in requests

`network.fetch` fills a `{{secret.<key>}}` placeholder in request header values only, for example `Authorization: Bearer {{secret.api_key}}`. The same text in a request body or in the URL is sent unchanged as plain text, with no error, so customer text in a body cannot pull a key into the payload. A provider that only accepts its key in the body or the URL cannot be used with a host-held secret.

- Never put untrusted text (anything a customer or an operator typed) into a header value: the host fills a placeholder wherever it appears in a header value.
- A header placeholder for a setting that is not a declared secret fails with `unknown_setting`; a declared secret with no value fails with `secret_not_set`. Neither error carries the value.
- Plugins never read a secret value (`settings.get` refuses secret settings), and answers that echo a secret come back with `[redacted]`.
- This narrows where the host writes a secret; it is a guardrail, not a sandbox. A plugin still chooses the header name and which of its allowed hosts receives it.

The test kit's fake host applies the same rule. The design record is `packages/contracts/rfc/0015-secret-substitution-headers-only.md`.

## Channel routing

`slots.call` on a slot whose registry scope is `channel` (today `notification`) routes on `input.channel`. A plugin that serves one channel claims the slot with that `scope_value`, once per channel; a claim without `scope_value` serves every channel.

- The claimant whose `scope_value` equals `input.channel` answers. When there is none, a claimant without `scope_value` answers. When there is neither, the call fails with `not_found` and no plugin runs.
- A call that names a `provider` reaches it when it is one of those claimants; a provider that does not serve the channel gets `not_found`.
- `describe` and `getStatus` carry no channel, so every claimant is eligible: name the provider with `provider`, or the first claimant in plugin list order answers.
- Slots with any other scope ignore `input.channel`. The test kit's fake host routes the same way. The design record is `packages/contracts/rfc/0016-channel-scoped-slot-routing.md`.

## Events

Explicit subscribers (`events.on`) receive the payload in the named handler. Plugins that claim the `event-subscriber` slot receive every catalogued event (and uncatalogued names they listed) as `{ name, payload, source, emitted_at }` through `handleEvent`, except their own emissions. Catalogued payloads are validated against the catalog schema. Nested emits from handlers stop at depth four. Plugins that claim `audit-sink` receive audit entries after commit and never their own rows. One failing subscriber does not stop the others.

## Jobs

Declared jobs run on host-owned timers (interval or five-field cron in UTC). A job never overlaps itself. Timers never keep the process alive. Detach and shutdown clear every timer for that plugin. Job run state is in memory only and is re-armed at every boot from the manifest.

## Inbound webhooks

`POST /webhooks/:plugin/:name` is public on the system and commerce stages, rate-limited, and size-capped at 1 MiB. Handlers receive lower-case headers (cookies withheld) and the exact raw bytes as text and base64. Query strings are refused. Unknown receivers answer 404; a bad handler answer becomes 502 without repeating the plugin text. Plugins load at boot only.
