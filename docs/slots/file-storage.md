---

title: File storage slot
section: Slots
order: 20
---

# File storage slot

Stores files by path with base64 content, entity tags and prefix listing. Whole-file handlers sit beside streaming upload and ranged read so large files never need to live whole in memory. Field tables and plugin cases live in the generated [file-storage slot contract](../../packages/contracts/specs/slot-file-storage.md).

## put

Stores a file, replacing any earlier file at the path. Input is path, base64 content and optional content type. Output is path, size and etag. Errors: `bad_input`, `payload_too_large`.

## get

Reads a whole file. Input is the path. Output is base64 content, content type, size and etag. Errors: `not_found`.

## delete

Removes a file. Input is the path. Output is whether a file was deleted. Errors: `bad_input`.

## list

Lists files under a prefix, one page at a time. Input is optional prefix, limit and cursor. Output is items and the next cursor. Errors: `bad_input`, `bad_cursor`.

## beginUpload

Starts a chunked upload. Input is optional path hint and content type. Output is an upload id. Errors: `bad_input`.

## writeChunk

Appends one ordered chunk. Input is upload id, offset and base64 content. Output is bytes received so far. Errors: `not_found`, `bad_input`, `payload_too_large`.

## commitUpload

Finishes an upload and publishes the stored path. Input is upload id and optional expected size. Output is path, size and etag. Errors: `not_found`, `bad_input`, `payload_too_large`.

## abortUpload

Discards an open upload. Input is the upload id. Output is whether an upload was aborted. Errors: `bad_input`.

## readChunk

Reads a byte range of a stored file. Input is path, offset and length. Output is base64 content, size, etag and content type. Errors: `not_found`, `bad_input`.
