# Backup destination slot contract (version 0.2.0, experimental)

A backup destination. Several can be active at once; each stores its own copy of an archive that the export command produces.

The slot has mode `multi`. Built-in default: none; the export command produces the archive.
This file is generated from `slot-shapes/backup-destination.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `upload` | Receive one numbered part of an archive. | `backup_id: id`, `part: int:0`, `content_base64: b64`, `final: bool` | `received: int:0`, `complete: bool` | `bad_input`, `payload_too_large`, `unavailable` |
| `list` | List the complete archives. | none | `backups: [{"backup_id":"id","size":"int:0","created_at":"time"}]` | `unavailable` |
| `verify` | Compare the stored archive with a SHA-256 checksum. | `backup_id: id`, `checksum_sha256: string` | `matches: bool` | `not_found` |
| `delete` | Remove an archive. | `backup_id: id` | `deleted: bool` | `bad_input` |

## Examples

- `upload`: input `{"backup_id":"b1","part":0,"content_base64":"aGVsbG8=","final":true}`, output `{"received":5,"complete":true}`
- `list`: input `{}`, output `{"backups":[{"backup_id":"b1","size":5}]}`
- `verify`: input `{"backup_id":"b1","checksum_sha256":"2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"}`, output `{"matches":true}`
- `delete`: input `{"backup_id":"b1"}`, output `{"deleted":true}`

## Rules

- An archive is sent as numbered parts starting at 0, and the call with final true completes it; received is the number of bytes of this part.
- verify compares the SHA-256 of the whole archive, as a lowercase hex string, with checksum_sha256, and fails with not_found for an archive that is not stored. Several destinations can be active at once; each stores its own copy.

## Plugin cases

- `upload-list-verify-delete`: An archive is stored, listed, verified and removed.
