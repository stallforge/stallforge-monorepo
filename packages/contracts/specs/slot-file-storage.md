# File storage slot contract (version 0.2.0, experimental)

File storage by path with base64 content, an entity tag and listing by prefix.

The slot has mode `exclusive`. Built-in default: local disk.
This file is generated from `slot-shapes/file-storage.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `put` | Store a file, replacing any earlier file at the path. | `path: key`, `content_base64: b64`, `content_type?: string` | `path: key`, `size: int:0`, `etag: string` | `bad_input`, `payload_too_large` |
| `get` | Read a file. | `path: key` | `content_base64: b64`, `content_type: string\|null`, `size: int:0`, `etag: string` | `not_found` |
| `delete` | Remove a file. | `path: key` | `deleted: bool` | `bad_input` |
| `list` | List files under a prefix, one page at a time. | `prefix?: key`, `limit?: int:1:1000`, `cursor?: string\|null` | `items: [{"path":"key","size":"int:0","etag":"string"}]`, `next_cursor: string\|null` | `bad_input`, `bad_cursor` |

## Examples

- `put`: input `{"path":"case/a.txt","content_base64":"aGVsbG8=","content_type":"text/plain"}`, output `{"path":"case/a.txt","size":5}`
- `get`: input `{"path":"case/a.txt"}`, output `{"content_base64":"aGVsbG8=","size":5}`
- `delete`: input `{"path":"case/a.txt"}`, output `{"deleted":true}`
- `list`: input `{"prefix":"case/"}`, output `{"items":[{"path":"case/a.txt","size":5}],"next_cursor":null}`

## Rules

- Content crosses as base64 and one call carries at most the SDK message size; larger files need the streaming interface of a later version.
- put replaces an existing file, and the etag changes when the content changes.
- list returns paths in ascending order, filtered by prefix, and next_cursor is null on the last page.
- Paths are relative, use forward slashes and never leave the storage root; a path that contains .. fails with bad_input.

## Plugin cases

- `put-get-list-delete`: A stored file can be read, listed and deleted.
- `a-path-that-leaves-the-root-is-refused`: A path with .. is refused.
