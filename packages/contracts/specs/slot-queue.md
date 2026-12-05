# Queue slot contract (version 0.2.0, experimental)

A named message queue with reservation, acknowledgement and de-duplication.

The slot has mode `exclusive`. Built-in default: database-backed queue.
This file is generated from `slot-shapes/queue.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `enqueue` | Add a message to a queue. | `queue: id`, `payload: json`, `delay_seconds?: int:0:86400`, `dedupe_key?: id` | `message_id: id`, `duplicate: bool` | `bad_input`, `payload_too_large` |
| `reserve` | Take ready messages and hide them for a while. | `queue: id`, `max?: int:1:100`, `visibility_seconds?: int:1:3600` | `messages: [{"message_id":"id","payload":"json","attempt":"int:1"}]` | `bad_input` |
| `acknowledge` | Finish a reserved message for good. | `queue: id`, `message_id: id` | `acknowledged: bool` | `bad_input` |
| `depth` | Count ready and reserved messages. | `queue: id` | `ready: int:0`, `reserved: int:0` | `bad_input` |

## Examples

- `enqueue`: input `{"queue":"q-a","payload":{"n":1}}`, output `{"duplicate":false}`
- `reserve`: input `{"queue":"q-a","max":1}`, output `{"messages":[{"payload":{"n":1},"attempt":1}]}`
- `acknowledge`: input `{"queue":"q-c","message_id":"nope"}`, output `{"acknowledged":false}`
- `depth`: input `{"queue":"q-a"}`, output `{"ready":2,"reserved":0}`

## Rules

- reserve returns ready messages in the order they were enqueued and hides them for visibility_seconds; a message that is not acknowledged becomes ready again with attempt increased by one.
- acknowledge removes a reserved message for good and returns acknowledged false for an unknown message or one that is not reserved.
- An enqueue with a dedupe_key that is already known returns the first message id with duplicate true and adds nothing.

## Plugin cases

- `first-in-first-out`: Messages come out in order and acknowledgement removes them.
- `duplicates-are-ignored`: A repeated dedupe key adds nothing.
- `unknown-message-is-not-acknowledged`: Acknowledging an unknown message is false, not an error.
