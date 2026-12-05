# Template engine slot contract (version 0.2.0, experimental)

A template engine that fills a template with data and checks templates. Logic-less, with escaping on by default.

The slot has mode `exclusive`. Built-in default: logic-less renderer with escaping on.
This file is generated from `slot-shapes/template-engine.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `render` | Fill a template with data. | `template: text`, `data: obj`, `format?: enum:text,html` | `output: text`, `escaped: bool` | `bad_input` |
| `validate` | Check that a template is well formed. | `template: text` | `valid: bool`, `errors: ["string"]` | `bad_input` |

## Examples

- `render`: input `{"template":"Hello {{name}}","data":{"name":"Ada"},"format":"text"}`, output `{"output":"Hello Ada"}`
- `validate`: input `{"template":"Hello {{name}}"}`, output `{"valid":true,"errors":[]}`

## Rules

- A tag {{name}} is replaced by the value at that name in data; a dotted name such as {{order.number}} reads a nested value; a missing name renders as an empty string.
- With format html (the default) the characters & < > " and ' in substituted values are escaped as &amp; &lt; &gt; &quot; and &#39;; with format text nothing is escaped. Template text outside tags is never changed.
- Templates hold no logic: no loops, conditions, scripts or includes. An unclosed tag makes validate return valid false.

## Plugin cases

- `values-are-substituted`: Names, dotted names and missing names render as the rules say.
- `html-escapes-values`: html output escapes substituted values.
- `an-unclosed-tag-is-invalid`: validate accepts a good template and refuses an unclosed tag.
