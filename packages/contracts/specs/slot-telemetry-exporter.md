# Telemetry exporter slot contract (version 0.2.0, experimental)

A fan-out exporter of spans and metrics to an observability backend.

The slot has mode `fan-out`. Built-in default: instrumentation only, no exporter.
This file is generated from `slot-shapes/telemetry-exporter.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `exportSpans` | Receive finished spans. | `spans: [{"trace_id":"id","span_id":"id","parent_span_id":"id\|null","name":"string","start":"time","end":"time","status":"enum:ok,error,unset","attributes?":"obj"}]` | `accepted: int:0`, `dropped: int:0` | `bad_input`, `unavailable` |
| `exportMetrics` | Receive metric points. | `metrics: [{"name":"string","kind":"enum:counter,gauge,histogram","value":"number","labels?":"map","at":"time"}]` | `accepted: int:0`, `dropped: int:0` | `bad_input`, `unavailable` |
| `flush` | Send buffered data to the backend. | none | `flushed: bool` | `unavailable` |

## Examples

- `exportSpans`: input `{"spans":[{"trace_id":"t1","span_id":"s1","parent_span_id":null,"name":"GET /orders","start":"2026-01-01T00:00:00Z","end":"2026-01-01T00:00:01Z","status":"ok"}]}`, output `{"accepted":1,"dropped":0}`
- `exportMetrics`: input `{"metrics":[{"name":"http_requests_total","kind":"counter","value":1,"labels":{"route":"/orders"},"at":"2026-01-01T00:00:00Z"}]}`, output `{"accepted":1,"dropped":0}`
- `flush`: input `{}`, output `{"flushed":true}`

## Rules

- accepted plus dropped equals the number of items in the call; a plugin drops items only when its own buffer is full, and one small batch is always accepted.
- An exporter never changes the data it receives and never fails a request of the store: a failure is reported as unavailable and the host drops the batch.
- flush sends buffered data and returns when it has been handed to the backend.

## Plugin cases

- `export-spans`: One span is accepted.
- `export-metrics-and-flush`: One metric point is accepted and flush answers.
