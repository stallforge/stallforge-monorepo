# Audit sink slot contract (version 0.2.0, experimental)

A fan-out receiver of audit entries; every installed sink gets every entry.

The slot has mode `fan-out`. Built-in default: audit table in the active database.
This file is generated from `slot-shapes/audit-sink.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `write` | Receive a batch of audit entries. | `entries: [{"id":"id","at":"time","actor":"string","action":"string","target":"string\|null","outcome":"enum:success,denied,failure","scope?":"obj\|null","details?":"obj"}]` | `accepted: int:0` | `bad_input`, `unavailable` |
| `stats` | Count the distinct entries accepted so far. | none | `received: int:0` | none |

## Examples

- `write`: input `{"entries":[{"id":"e1","at":"2026-01-01T00:00:00Z","actor":"user:1","action":"setting.changed","target":null,"outcome":"success"},{"id":"e2","at":"2026-01-01T00:00:01Z","actor":"user:1","action":"role.created","target":"role:1","outcome":"success"}]}`, output `{"accepted":2}`
- `stats`: input `{}`, output `{"received":2}`

## Rules

- write receives entries in the order they happened; an entry whose id was accepted before is ignored and not counted in accepted.
- A sink that cannot keep up fails with unavailable and the host retries; it never drops entries silently.
- stats counts distinct entry ids accepted since the plugin loaded.

## Plugin cases

- `duplicates-are-ignored`: An entry id that was already accepted is not counted again.
