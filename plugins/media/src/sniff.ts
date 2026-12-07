export const MIN_HEAD_BYTES = 12;
const startsWith = (head: Uint8Array, bytes: number[], at = 0) => bytes.every((value, i) => head[at + i] === value);
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

const SIGNATURES: Array<{ type: string; test: (head: Uint8Array) => boolean }> = [
  { type: 'image/jpeg', test: (h) => startsWith(h, [0xff, 0xd8, 0xff]) },
  { type: 'image/png', test: (h) => startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { type: 'image/gif', test: (h) => startsWith(h, ascii('GIF87a')) || startsWith(h, ascii('GIF89a')) },
  { type: 'image/webp', test: (h) => startsWith(h, ascii('RIFF')) && startsWith(h, ascii('WEBP'), 8) },
  { type: 'application/pdf', test: (h) => startsWith(h, ascii('%PDF-')) },
  { type: 'application/zip', test: (h) => startsWith(h, [0x50, 0x4b, 0x03, 0x04]) },
];

export function sniffType(head: Uint8Array): string | null {
  if (head.length < MIN_HEAD_BYTES) return null;
  return SIGNATURES.find((signature) => signature.test(head))?.type ?? null;
}

/** Pixel size read from the header: png and gif only. Other types return null. */
export function imageSize(type: string, head: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (type === 'image/png' && head.length >= 24) return { width: view.getUint32(16), height: view.getUint32(20) };
  if (type === 'image/gif' && head.length >= 10) {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  return null;
}
