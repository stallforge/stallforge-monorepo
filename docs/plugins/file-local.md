---
title: Local file storage
section: Plugins
order: 40
---

# Local file storage

The `file-local` plugin is the built-in file-storage provider. It stores bytes on the instance disk under a configured root, streams uploads through temporary files, and serves ranged reads by path. It is required and claims the exclusive `file-storage` slot, so product images work with no other storage plugin installed.

Replace it with a cloud storage plugin that implements the same [file-storage slot](../slots/file-storage.md). The runtime names no plugin: upload and serve go through the slot only.

## Settings

| Key | Required | Default | Meaning |
| --- | --- | --- | --- |
| `root` | yes | instance `uploads` folder when unset at boot | Absolute directory that holds committed files and `.tmp` uploads |
| `max_bytes` | no | `10485760` | Provider-side size ceiling for a single file |

A missing `root` is filled once at boot from the instance data directory (`uploads/`). Keys and paths are validated so `..`, absolute paths, backslashes, NUL bytes and symlink escapes outside the root are refused.

## Streaming contract

Handlers match the slot: whole-file `put` / `get` / `delete` / `list`, plus `beginUpload`, `writeChunk`, `commitUpload`, `abortUpload` and `readChunk`. Chunks are at most 256 KiB of raw bytes (base64 across the SDK). Commit renames the temp file under `<root>/<first two hash characters>/…` and returns path, size and SHA-256 etag. A job sweeps temp files older than one hour.

## Storage scan profile

Bundled image plugins of type `file-storage` load under the storage scan profile, which allows `node:fs`, `node:fs/promises` and `node:crypto` so the provider can touch disk. That profile applies only to those bundled image plugins. Every other plugin kind — and a file-storage plugin loaded without the profile — still cannot import those modules. Reviewed in-process like the database-driver profile; the file-storage slot remains the only door for files.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source code only through the brand module of the contracts package. Metadata files, such as this page, the package manifest and the changelog, may carry it.
