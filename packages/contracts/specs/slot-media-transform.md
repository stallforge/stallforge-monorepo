# Media transform slot contract (version 0.2.0, experimental)

A media transform for images: resize and convert. Originals are stored untouched; this plugin makes variants.

The slot has mode `exclusive`. Built-in default: none; originals served as uploaded.
This file is generated from `slot-shapes/media-transform.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `transform` | Apply operations to an image in order. | `content_base64: b64`, `content_type: string`, `operations: [{"op":"enum:resize,convert","width?":"int:1:10000","height?":"int:1:10000","fit?":"enum:cover,contain","format?":"enum:jpeg,png,webp"}]` | `content_base64: b64`, `content_type: string`, `width: int:1\|null`, `height: int:1\|null` | `bad_input`, `payload_too_large`, `unavailable` |

## Examples

- `transform`: input `{"content_base64":"R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","content_type":"image/gif","operations":[{"op":"resize","width":2,"height":3,"fit":"cover"},{"op":"convert","format":"png"}]}`, output `{"content_type":"image/png","width":2,"height":3}`

## Rules

- Operations run in the order given. resize needs width, height or both; with both and fit cover the result has exactly those dimensions. convert needs format and sets the output type to image/<format>, which is image/jpeg for jpeg.
- An empty operations list, an unsupported input type or a corrupt image fails with bad_input. Content crosses as base64 within the SDK message size; width and height are null for output that is not an image.
- Plugin cases send a 1 by 1 pixel GIF.

## Plugin cases

- `resize-then-convert`: A GIF is resized to 2 by 3 and converted to PNG.
- `no-operations-is-refused`: An empty operations list fails with bad_input.
