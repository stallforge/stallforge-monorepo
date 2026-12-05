# Cdn slot contract (version 0.2.0, experimental)

A CDN or edge provider. The base sends cache headers and purge events; this plugin applies the purges.

The slot has mode `exclusive`. Built-in default: none; cache headers and purge events only.
This file is generated from `slot-shapes/cdn.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `purge` | Purge cached content by url, tag or everything. | `urls?: ["string"]`, `tags?: ["id"]`, `everything?: bool` | `accepted: bool`, `purge_id: id` | `bad_input`, `not_configured`, `unavailable`, `rate_limited` |
| `purgeStatus` | Read the state of a purge. | `purge_id: id` | `status: enum:pending,done,failed` | `not_found` |

## Examples

- `purge`: input `{"urls":["https://shop.example.test/a"]}`, output `{"accepted":true}`
- `purgeStatus`: input `{"purge_id":"p1"}`, output `{"status":"done"}`

## Rules

- purge needs at least one of urls, tags or everything true; a call with none fails with bad_input, and so does a kind of purge the plugin does not support.
- purge is idempotent: purging the same url twice is fine.

## Plugin cases

- `purge-and-read-status`: A url purge is accepted and its state can be read.
- `purge-needs-a-target`: A purge with no target fails with bad_input.
- `unknown-purge-is-not-found`: An unknown purge id fails with not_found.
