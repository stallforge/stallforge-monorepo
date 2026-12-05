# Event subscriber slot contract (version 0.2.0, experimental)

A fan-out subscriber that receives event envelopes. The handler contract is fixed here; delivery of every dispatched event to claimants is wired by the host later.

The slot has mode `fan-out`. Built-in default: none.
This file is generated from `slot-shapes/event-subscriber.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `handleEvent` | Receive one event envelope. | `name: string`, `payload: json`, `source: string`, `emitted_at: time` | `handled: bool` | `bad_input` |

## Examples

- `handleEvent`: input `{"name":"order.placed","payload":{"order_id":"o1"},"source":"orders","emitted_at":"2026-01-01T00:00:00Z"}`, output `{}`

## Rules

- The host calls handleEvent with an envelope for each event a subscriber asked for. A subscriber that does not care about an event returns handled false and does not throw.
- Events can arrive more than once and out of order; handling the same envelope twice must leave the same result.
- A subscriber returns quickly; slow work goes to a queue or a job.

## Plugin cases

- `accepts-an-envelope`: An envelope is answered with a handled flag, twice in a row.
- `an-unknown-event-is-ignored`: An event the subscriber does not know is answered, not thrown.
