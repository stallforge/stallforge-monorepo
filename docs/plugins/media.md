---
title: Media plugin
section: Plugins
order: 46
---

# Media Plugin

Core [Media](../media.md) already uploads and serves public files through `/media/uploads` and `/media/files/:id`. This optional plugin adds managed private assets with signed links, alt text and dimensions, and image variants through the `media-transform` slot. It imports only the SDK and stores bytes through the `file-storage` slot.

## Upload Managed Assets

Staff with `assets:write` upload in three steps. Chunks never stay in plugin memory beyond one request.

1. `POST /plugins/media/uploads` with `{ "is_private": true }` (or omit `is_private` for a public managed asset). The answer is `{ "upload_id", "chunk_bytes": 262144 }`.
2. `POST /plugins/media/uploads/:id/chunks` with only `{ "offset", "content_base64" }`. Any other body key is `bad_input`. The first chunk must be at least 12 bytes so the type can be sniffed from the bytes; client `Content-Type` and file names are ignored.
3. `POST /plugins/media/uploads/:id/complete` commits the provider upload and returns `{ "id", "content_type", "size", "is_private", "width", "height" }`. The storage path never appears in a response.

`DELETE /plugins/media/uploads/:id` aborts an open upload. An hourly `sweep-uploads` job aborts open uploads older than `upload_ttl_seconds`.

## Allowed Types And Size

Setting `allowed_types` defaults to `image/jpeg,image/png,image/webp,image/gif`. You may add `application/pdf` or `application/zip`. `image/svg+xml` is always removed from the allow list, even when you list it. An unsupported type answers `bad_input` with `details.reason` set to `unsupported_media_type`.

Setting `max_bytes` (default `10485760`) is checked on every chunk as the sum of decoded lengths. The first chunk that would go over the limit aborts the upload with `payload_too_large` and `details.limit`.

## Private Files And Signed Links

A private asset is marked by `is_private`, not by a special storage path. The provider still chooses the committed path. Staff with `assets:read` call `GET /plugins/media/assets/:id/signed-url` to mint a link. The answer includes `url`, `expires`, `sig`, and `expires_at`. The secret setting `signing_key` has no default and no fallback; when it is unset, minting answers `secret_not_set` (409).

`GET /plugins/media/content/:id` is a publishable embed route. For a private asset it requires valid `expires` and `sig` query values. A missing, malformed, expired, tampered, or cross-asset signature answers 403. When `expires` or `sig` is present, the signature is checked before the asset row is loaded, so an unknown id with a bad signature also answers 403. Public managed assets answer without a signature. Private answers send `cache-control: private, no-store`; public answers send a short public cache header.

Because plugin route answers carry only JSON today, the content route returns base64 chunks of at most 262144 bytes (`content_base64`, `content_type`, `size`, `etag`, `offset`, `next_offset`). A plain `<img src>` pointing at a private link shows nothing; a storefront server must fetch and assemble the bytes.

## Asset Records And Core File Metadata

`GET /plugins/media/assets` and `GET /plugins/media/assets/:id` list and read managed assets (never with `storage_path`). `PUT /plugins/media/assets/:id` sets `alt_text` (up to 500 characters) and optional `width` / `height`. `DELETE /plugins/media/assets/:id` deletes the stored original, any variants, and the row.

`PUT /plugins/media/files/:file_id/meta` stores alt text and dimensions for any core file id (including files uploaded through `/media/uploads`). The plugin cannot confirm that the id exists in the core `files` table; a row for a missing id is harmless metadata. `GET /plugins/media/store/files/:file_id/meta` is publishable and returns only `file_id`, `alt_text`, `width`, and `height`.

## Image Variants

`POST /plugins/media/assets/:id/variants` calls the exclusive `media-transform` slot for each configured width (`variant_widths`, default `320,640,1280`, at most six values from 1 to 10000) and stores the results. With no provider the route answers `{ "status": "skipped", "reason": "no_media_transform_provider" }`. Originals larger than 700000 bytes are skipped with reason `too_large`. Non-image assets answer `bad_input` with `details.reason` `not_an_image`. Serve a variant with `GET /plugins/media/content/:id?variant=w320` (private variants still need the asset signature).

This plugin does not strip image metadata. Without an image library in core that work is not feasible for originals; a transform provider may drop metadata when it re-encodes variants.

## Permissions And Settings

| Permission | Use |
| --- | --- |
| `assets:read` | List and get assets, mint signed links |
| `assets:write` | Upload, update, delete, generate variants, write file meta |

| Setting | Default | Meaning |
| --- | --- | --- |
| `allowed_types` | raster MIME list | Comma-separated sniffed types; SVG is always refused |
| `max_bytes` | `10485760` | Per-file byte ceiling counted per chunk |
| `signing_key` | (secret, required) | HMAC key for private links; no default |
| `signed_url_ttl_seconds` | `3600` | Default private link lifetime |
| `upload_ttl_seconds` | `3600` | Open upload sweep age |
| `variant_widths` | `320,640,1280` | Variant widths in pixels |
| `variant_format` | `webp` | Variant output format (`webp`, `jpeg`, or `png`) |
