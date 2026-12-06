---
title: File storage slot
section: Slots
order: 20
---

# File Storage Slot

File storage providers store files by path with base64 content, entity tags, and prefix listing. Whole-file handlers sit beside streaming upload and ranged read so large files never live whole in memory. Field tables and plugin cases live in `packages/contracts/specs/slot-file-storage.md`.

## Store a Whole File With `put`

`put` stores a file, replacing any earlier file at the path. Input takes path, base64 content, and optional content type; output returns path, size, and etag, failing with `bad_input` or `payload_too_large`.

## Read a Whole File With `get`

`get` reads a whole file by path, returning base64 content, content type, size, and etag, or failing with `not_found`.

## Remove a File With `delete`

`delete` removes a file at a path and reports whether a file was deleted, failing with `bad_input`.

## List Stored Paths With `list`

`list` pages through stored files under an optional prefix with limit and cursor, returning items and the next cursor, or failing with `bad_input` or `bad_cursor`.

## Start a Chunked Upload With `beginUpload`

`beginUpload` starts a chunked upload from an optional path hint and content type, returning an upload id or failing with `bad_input`.

## Append Upload Bytes With `writeChunk`

`writeChunk` appends one ordered chunk given an upload id, offset, and base64 content, returning total bytes received so far or failing with `not_found`, `bad_input`, or `payload_too_large`.

## Publish a Chunked Upload With `commitUpload`

`commitUpload` finishes an upload by upload id and optional expected size, returning path, size, and etag or failing with `not_found`, `bad_input`, or `payload_too_large`.

## Discard an Open Upload With `abortUpload`

`abortUpload` cancels an open upload by upload id and reports whether an upload was aborted, failing with `bad_input`.

## Read a Byte Range With `readChunk`

`readChunk` reads a byte range by path, offset, and length, returning base64 content, size, etag, and content type, or failing with `not_found` or `bad_input`.
