# Notification slot contract (version 0.2.0, experimental)

A notification provider, one per channel such as email or sms. It sends messages and reports their status.

The slot has mode `exclusive` and is scoped per channel. Built-in default: outbox that records messages without sending.
This file is generated from `slot-shapes/notification.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `describe` | List the channels this plugin delivers. | none | `channels: ["id"]` | none |
| `send` | Send one message on a channel. | `channel: id`, `to: string`, `subject?: string\|null`, `body_text: text`, `body_html?: text\|null` | `message_id: id`, `status: enum:queued,sent,delivered,failed` | `bad_input`, `not_configured`, `unavailable`, `rate_limited` |
| `getStatus` | Read the delivery status of a message. | `message_id: id` | `status: enum:queued,sent,delivered,failed`, `reason: string\|null` | `not_found` |

## Examples

- `describe`: input `{}`, output `{}`
- `send`: input `{"channel":"email","to":"user@example.test","subject":"Hi","body_text":"Hello"}`, output `{"message_id":"n1","status":"queued"}`
- `getStatus`: input `{"message_id":"n1"}`, output `{"status":"sent","reason":null}`

## Rules

- describe lists the channels this plugin delivers, for example email; the plugin claims the slot once for each channel it serves.
- send with an empty to fails with bad_input; a delivery that fails later shows as status failed with a reason, not as an error of send, and a bounce never makes send throw.

## Plugin cases

- `send-and-read-status`: A message is sent on a listed channel and its status can be read.
- `an-empty-recipient-is-refused`: send without a recipient fails with bad_input.
- `unknown-message-is-not-found`: Reading an unknown message fails with not_found.
