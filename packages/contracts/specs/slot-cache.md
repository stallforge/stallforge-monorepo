# Cache slot contract (version 0.2.0, experimental)

A key-value cache with optional expiry. Values are plain data and are copied in and out.

The slot has mode `exclusive`. Built-in default: in-process cache.
This file is generated from `slot-shapes/cache.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `get` | Read one key. | `key: key` | `found: bool`, `value: json` | `bad_input` |
| `set` | Store one value, replacing any earlier value. | `key: key`, `value: json`, `ttl_seconds?: int:1:31536000` | `stored: bool` | `bad_input`, `payload_too_large` |
| `delete` | Remove one key. | `key: key` | `deleted: bool` | `bad_input` |
| `clear` | Remove every key under a prefix, or every key. | `prefix?: key` | `removed: int:0` | `bad_input` |

## Examples

- `get`: input `{"key":"case:a"}`, output `{"found":true,"value":{"n":1}}`
- `set`: input `{"key":"case:a","value":{"n":1}}`, output `{"stored":true}`
- `delete`: input `{"key":"case:b"}`, output `{"deleted":true}`
- `clear`: input `{"prefix":"p:"}`, output `{"removed":2}`

## Rules

- A key that was never set, was deleted or has expired reads as found false with value null.
- set replaces any earlier value; ttl_seconds, when given, makes the entry expire after that many seconds, and a plugin may expire it sooner but never later.
- clear without a prefix removes every key; the result counts the keys removed.

## Plugin cases

- `set-then-get`: A stored value reads back unchanged.
- `missing-key-reads-as-absent`: A key never set is absent.
- `delete-removes-the-key`: A deleted key is gone and a second delete says so.
- `clear-by-prefix`: Clearing a prefix removes only the keys under it.
