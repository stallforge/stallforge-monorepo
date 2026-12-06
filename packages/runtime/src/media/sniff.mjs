// Image type from the first bytes. No header, file name or client claim reaches this module.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MIN_BYTES = 12;
const WHITESPACE = new Set([0x09, 0x0a, 0x0c, 0x0d, 0x20]);

const startsWith = (bytes, signature, at = 0) => signature.every((value, i) => bytes[at + i] === value);
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

/** Index of the first byte after a UTF-8 byte order mark and whitespace. */
function skipLead(bytes) {
  let at = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while (at < bytes.length && WHITESPACE.has(bytes[at])) at += 1;
  return at;
}

/** @returns {'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | null} */
export function sniffRaster(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < MIN_BYTES) return null;
  // Markup never counts, whatever else the bytes contain.
  if (bytes[skipLead(bytes)] === 0x3c) return null;
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, PNG)) return 'image/png';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp';
  return null;
}

/** True when the first bytes open an SVG document: an optional prolog, comments and doctype, then an svg root element. */
export function looksLikeSvg(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return false;
  const text = Buffer.from(bytes.subarray(skipLead(bytes), 1024))
    .toString('latin1')
    .toLowerCase();
  const stripped = text.replace(/^(?:<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!doctype[^>]*>|\s+)+/, '');
  return /^<svg[\s>/]/.test(stripped);
}
