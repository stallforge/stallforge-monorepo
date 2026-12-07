---
title: Media
section: Guides
order: 20
---

# Media

You upload product images and other store files through the runtime HTTP routes, and the kernel delegates byte storage to the active provider on the `file-storage` slot. A built-in local-disk provider ships out of the box so a store handles images on install without blocking replacement by a cloud storage plugin.

## Upload and Serve Routes

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `POST` | `/media/uploads` | Staff with `media:write` | Streams the request body without buffering the whole file |
| `GET` | `/media/files/:id` | Publishable embed | Resolves store by request host with no Origin check, safe for `<img>` tags |

The upload route returns only `id`, `content_type`, and `size`. Attach those file ids to a product's `images` array in [Catalog Plugin](plugins/catalog.md).

## Sniff Content Types From Bytes

The server determines the content type from the first bytes of the uploaded stream rather than trusting the client `Content-Type` header. By default, uploads accept four raster formats:

- `image/jpeg`
- `image/png`
- `image/webp`
- `image/gif`

Any other file fails with `bad_input` and `details.reason` set to `unsupported_media_type`. SVG uploads stay disabled by default. To enable SVG, set `media.allow_svg` to `true` and add `image/svg+xml` to `media.allowed_types`; the serve route then delivers SVGs as attachments with a strict content security policy that blocks scripts.

## Media Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `media.allowed_types` | jpeg, png, webp, gif | Sniffed MIME types allowed on upload |
| `media.allow_svg` | `false` | Opt-in for SVG when also present in `media.allowed_types` |
| `media.max_bytes` | `10485760` (10 MiB) | Size limit counted as bytes arrive |

The route also enforces the runtime provider ceiling (`104857600` bytes). Exceeding the active limit fails with `payload_too_large` and aborts the upload so no temporary file stays on disk.

## Stream Chunks Without Path Injection

Uploads run in stream body mode with chunks of at most 256 KiB. When the storage provider is slow, the reader pauses so the source never moves more than two chunks ahead, and a client disconnect aborts the open upload. File serving reads through the provider in 256 KiB chunks and stops if the client cancels the download. The runtime passes only the stored `storage_ref` to the provider and never constructs filesystem paths from request input.

## Add Private Files And Variants

Core media keeps public uploads and embed serving. Private files with signed expiring links, alt text and dimensions beside every file id, and image variants need the optional [Media plugin](plugins/media.md).

See [Public API](api.md) for embed host resolution and [Local File Storage](plugins/file-local.md) for the built-in storage provider.
