---
title: Local file storage
section: Plugins
order: 45
---

# Local File Storage

The required `file-local` plugin implements the exclusive `file-storage` slot on the instance filesystem, streaming uploads through temp files and serving byte ranges by reference. You can swap in a cloud storage plugin implementing [File Storage Slot](../slots/file-storage.md) because core media routes depend only on the slot, never on `file-local` by name. See [Media](../media.md) for HTTP upload and embed routes.

## Configure Storage Settings

| Key | Required | Default | Meaning |
| --- | --- | --- | --- |
| `root` | yes | Instance `uploads` directory when unset at boot | Directory holding committed files and `.tmp` uploads |
| `max_bytes` | no | `10485760` | Provider-side size ceiling for a single file |

Boot fills an empty `root` from the instance `uploads/` directory once. Path validation rejects `..`, absolute paths, backslashes, NUL bytes, and symlink escapes outside `root`.

## Stream Chunks Safely

Handlers implement whole-file `put`, `get`, `delete`, and `list` alongside `beginUpload`, `writeChunk`, `commitUpload`, `abortUpload`, and `readChunk`. `writeChunk` accepts up to 1 MiB per call (`MAX_MESSAGE_BYTES`), `readChunk` reads up to 256 KiB per call, and the runtime uploader streams 256 KiB chunks. `commitUpload` moves the temp file to `<root>/<two-hex-prefix>/...` and returns `path`, `size`, and SHA-256 `etag`, while an hourly job sweeps stale temp files older than one hour.

## Storage Scan Profile

Bundled `file-storage` image plugins load under the storage scan profile, permitting `node:fs`, `node:fs/promises`, and `node:crypto` for local disk access. Other plugin types and external file-storage plugins without that profile still cannot import filesystem modules, leaving the `file-storage` slot as the single integration seam.
