# Lock slot contract (version 0.2.0, experimental)

Named locks with an owner, a token and an expiry, for work that must not run twice at once.

The slot has mode `exclusive`. Built-in default: database-backed locks.
This file is generated from `slot-shapes/lock.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `acquire` | Take a lock if nobody holds it. | `name: id`, `owner: id`, `ttl_seconds: int:1:3600` | `acquired: bool`, `token: string\|null` | `bad_input` |
| `release` | Give a lock back with its token. | `name: id`, `token: string` | `released: bool` | `bad_input` |
| `extend` | Keep a lock longer with its token. | `name: id`, `token: string`, `ttl_seconds: int:1:3600` | `extended: bool` | `bad_input` |

## Examples

- `acquire`: input `{"name":"l1","owner":"a","ttl_seconds":30}`, output `{"acquired":true}`
- `release`: input `{"name":"l2","token":"wrong"}`, output `{"released":false}`
- `extend`: input `{"name":"l2","token":"wrong","ttl_seconds":30}`, output `{"extended":false}`

## Rules

- acquire returns acquired true with a token when nobody holds the lock, and acquired false with a null token while another holder has it.
- release and extend work only with the token acquire returned; a wrong or stale token returns false and changes nothing.
- A lock that is not extended is released by the provider after ttl_seconds.

## Plugin cases

- `one-holder-at-a-time`: A held lock cannot be taken until it is released.
- `a-wrong-token-changes-nothing`: Release and extend need the real token.
