// Time-ordered ids (UUID version 7). Ids made in the same millisecond still increase, so sorting by id
// gives creation order. The same text works as a TEXT value in SQLite and as a uuid value in PostgreSQL.
import crypto from 'node:crypto';

let lastMs = -1;
let seq = 0;

export function uuidv7(now = Date.now(), random = (size) => crypto.getRandomValues(new Uint8Array(size))) {
  let ms = now;
  if (ms <= lastMs) {
    ms = lastMs;
    seq += 1;
    if (seq > 0xfff) {
      ms += 1;
      seq = 0;
    }
  } else {
    seq = 0;
  }
  lastMs = ms;
  const bytes = random(16);
  const stamp = BigInt(ms);
  for (let i = 0; i < 6; i += 1) bytes[i] = Number((stamp >> BigInt(8 * (5 - i))) & 0xffn);
  bytes[6] = 0x70 | ((seq >> 8) & 0x0f);
  bytes[7] = seq & 0xff;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
