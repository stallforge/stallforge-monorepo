/// <reference types="node" />

export declare function packBundle(files: Array<{ path: string; bytes: Uint8Array }>): Buffer;

export declare function unpackBundle(
  buffer: Buffer | Uint8Array,
):
  | { ok: true; files: Array<{ path: string; bytes: Buffer }>; header: unknown }
  | { ok: false; reason: string; detail: string };
