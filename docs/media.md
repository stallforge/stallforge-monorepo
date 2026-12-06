---
title: Media
section: Guides
order: 30
---

# Media

Product images and other store files upload through the runtime and sit behind the file-storage slot. A built-in local-disk provider ships so a store can handle images on install; a cloud storage plugin can replace it through the same contract.

## Routes

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| `POST` | `/media/uploads` | Staff with `media:write` | Streams the request body; never buffers the whole file |
| `GET` | `/media/files/:id` | Publishable embed | Resolved by request host; no Origin check; safe for an `<img>` tag |

The upload response returns only `id`, `content_type` and `size`. Product rows store those ids in `images` (see [Catalog plugin](plugins/catalog.md)).

## Type check

The server decides the content type from the first bytes of the body, not from the client `Content-Type` header. By default only these rasters are accepted:

- `image/jpeg`
- `image/png`
- `image/webp`
- `image/gif`

Anything else fails with `bad_input` and `details.reason` set to `unsupported_media_type`. SVG is off by default. To allow it, set both `media.allow_svg` to `true` and include `image/svg+xml` in `media.allowed_types`. SVG is then served as an attachment with a content security policy that forbids scripts.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `media.allowed_types` | jpeg, png, webp, gif | Sniffed types that may be stored |
| `media.allow_svg` | `false` | Opt-in for SVG when also listed in allowed types |
| `media.max_bytes` | `10485760` (10 MiB) | Hard size limit counted as bytes arrive |

The route also caps the body at the provider ceiling. Crossing the limit fails with `payload_too_large` and aborts the in-progress upload so no leftover temp file remains.

## Streaming and memory

Uploads use a stream body mode: chunks are at most 256 KiB, the reader pauses when the provider is slow (at most two chunks ahead), and a client disconnect aborts the stored upload. Serving reads the file in the same chunk size through the provider; a cancelled download stops the read loop. The runtime never builds a filesystem path from user input — only the stored reference reaches the provider.

## Product images

Create or update a product with an `images` array of file ids returned from upload. The storefront fetch for a file uses the embed route and the store's host mapping (see [Public API](api.md)). See [Local file storage](plugins/file-local.md) for the built-in provider and how another plugin replaces it.
