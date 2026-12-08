// RFC 4648 base32 without padding on encode. Decode accepts lower case and spaces.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const LOOKUP = new Map([...ALPHABET].map((ch, i) => [ch, i]));

export function encodeBase32(bytes) {
  const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (input.length === 0) return '';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function decodeBase32(text) {
  if (typeof text !== 'string') throw new TypeError('base32 input must be text');
  const cleaned = text.replace(/\s+/g, '').replace(/=+$/g, '').toUpperCase();
  if (cleaned === '') return Buffer.alloc(0);
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of cleaned) {
    const n = LOOKUP.get(ch);
    if (n === undefined) throw new TypeError(`invalid base32 character: ${ch}`);
    value = (value << 5) | n;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}
