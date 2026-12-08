import type { VersionSpec } from './qr-tables.ts';
import { dataCodewords, FORMAT_M, VERSION_INFO, VERSIONS_M } from './qr-tables.ts';

export type QrMatrix = { size: number; modules: boolean[][] };
export class QrError extends Error {
  readonly code: 'too_long';
  constructor(code: 'too_long', message: string) {
    super(message);
    this.code = code;
  }
}

// GF(256) with the QR polynomial 0x11d.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}
const mul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);

export function rsGenerator(degree: number): Uint8Array {
  let poly = Uint8Array.of(1);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ mul(poly[j]!, EXP[i]!);
    }
    poly = next;
  }
  return poly; // leading coefficient first
}

export function rsRemainder(data: Uint8Array, degree: number): Uint8Array {
  const gen = rsGenerator(degree);
  const rem = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    for (let i = 0; i < degree; i++) rem[i] = rem[i]! ^ mul(gen[i + 1]!, factor);
  }
  return rem;
}

export function pickVersion(byteLength: number): VersionSpec {
  for (const spec of VERSIONS_M) {
    const countBits = spec.version < 10 ? 8 : 16;
    if (4 + countBits + 8 * byteLength <= dataCodewords(spec) * 8) return spec;
  }
  const last = VERSIONS_M[VERSIONS_M.length - 1]!;
  const capacity = Math.floor((dataCodewords(last) * 8 - 4 - 16) / 8);
  throw new QrError('too_long', `The text is too long for the largest supported code (${capacity} bytes at most)`);
}

export function dataBits(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const push = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, spec.version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capacity = dataCodewords(spec) * 8;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = new Uint8Array(capacity / 8);
  for (let i = 0; i < bits.length / 8; i++) for (let j = 0; j < 8; j++) out[i] = (out[i]! << 1) | bits[i * 8 + j]!;
  for (let i = bits.length / 8, pad = 0; i < out.length; i++, pad++) out[i] = pad % 2 === 0 ? 0xec : 0x11;
  return out;
}

export function interleave(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const blocks: { data: Uint8Array; ec: Uint8Array }[] = [];
  let offset = 0;
  for (const [count, size] of spec.groups) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + size);
      offset += size;
      blocks.push({ data: slice, ec: rsRemainder(slice, spec.ecPerBlock) });
    }
  }
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]!);
  for (let i = 0; i < spec.ecPerBlock; i++) for (const b of blocks) out.push(b.ec[i]!);
  return Uint8Array.from(out);
}

const sizeOf = (version: number): number => 17 + 4 * version;

/** Marks every module that is not data: finders, separators, timing, alignment, format, version and the dark module. */
export function reservedMap(spec: VersionSpec): boolean[][] {
  const n = sizeOf(spec.version);
  const r = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const rect = (row: number, col: number, h: number, w: number) => {
    for (let y = row; y < row + h; y++)
      for (let x = col; x < col + w; x++) if (y >= 0 && y < n && x >= 0 && x < n) r[y]![x] = true;
  };
  rect(0, 0, 9, 9);
  rect(0, n - 8, 9, 8);
  rect(n - 8, 0, 8, 9);
  rect(6, 0, 1, n);
  rect(0, 6, n, 1);
  for (const cy of spec.align) {
    for (const cx of spec.align) {
      const onFinder =
        (cy === 6 && cx === 6) || (cy === 6 && cx === spec.align.at(-1)) || (cx === 6 && cy === spec.align.at(-1));
      if (!onFinder) rect(cy - 2, cx - 2, 5, 5);
    }
  }
  if (spec.version >= 7) {
    rect(0, n - 11, 6, 3);
    rect(n - 11, 0, 3, 6);
  }
  return r;
}

const MASKS: readonly ((y: number, x: number) => boolean)[] = [
  (y, x) => (y + x) % 2 === 0,
  (y) => y % 2 === 0,
  (_y, x) => x % 3 === 0,
  (y, x) => (y + x) % 3 === 0,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (y, x) => ((y * x) % 2) + ((y * x) % 3) === 0,
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2 === 0,
  (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2 === 0,
];

function drawFixed(m: boolean[][], spec: VersionSpec): void {
  const n = m.length;
  const finder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const y = top + dy;
        const x = left + dx;
        if (y < 0 || y >= n || x < 0 || x >= n) continue;
        const ring = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        m[y]![x] = ring !== 4 && ring !== 2 && dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
      }
    }
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) {
    m[6]![i] = i % 2 === 0;
    m[i]![6] = i % 2 === 0;
  }
  for (const cy of spec.align) {
    for (const cx of spec.align) {
      const onFinder =
        (cy === 6 && cx === 6) || (cy === 6 && cx === spec.align.at(-1)) || (cx === 6 && cy === spec.align.at(-1));
      if (onFinder) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) m[cy + dy]![cx + dx] = Math.max(Math.abs(dy), Math.abs(dx)) !== 1;
    }
  }
  m[n - 8]![8] = true; // dark module
  const info = VERSION_INFO[spec.version];
  if (info !== undefined) {
    for (let i = 0; i < 18; i++) {
      const bit = ((info >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + n - 11;
      m[a]![b] = bit;
      m[b]![a] = bit;
    }
  }
}

export function writeFormat(m: boolean[][], mask: number): void {
  const n = m.length;
  const bits = FORMAT_M[mask]!;
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) m[i]![8] = bit(i);
  m[7]![8] = bit(6);
  m[8]![8] = bit(7);
  m[8]![7] = bit(8);
  for (let i = 9; i < 15; i++) m[8]![14 - i] = bit(i);
  for (let i = 0; i < 8; i++) m[8]![n - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) m[n - 15 + i]![8] = bit(i);
  m[n - 8]![8] = true;
}

export function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const line = (get: (i: number) => boolean) => {
    let run = 1;
    for (let i = 1; i < n; i++) {
      if (get(i) === get(i - 1)) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
    // finder-like pattern 1:1:3:1:1 with four light modules on either side
    for (let i = 0; i + 11 <= n; i++) {
      const w = Array.from({ length: 11 }, (_, k) => get(i + k));
      const a = [true, false, true, true, true, false, true, false, false, false, false];
      const b = [false, false, false, false, true, false, true, true, true, false, true];
      if (w.every((v, k) => v === a[k]) || w.every((v, k) => v === b[k])) score += 40;
    }
  };
  for (let y = 0; y < n; y++) line((i) => m[y]![i]!);
  for (let x = 0; x < n; x++) line((i) => m[i]![x]!);
  for (let y = 0; y + 1 < n; y++)
    for (let x = 0; x + 1 < n; x++) {
      const v = m[y]![x]!;
      if (v === m[y]![x + 1] && v === m[y + 1]![x] && v === m[y + 1]![x + 1]) score += 3;
    }
  let dark = 0;
  for (const row of m) for (const v of row) if (v) dark++;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

export function encode(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = pickVersion(bytes.length);
  const codewords = interleave(dataBits(bytes, spec), spec);
  const n = sizeOf(spec.version);
  const base = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  drawFixed(base, spec);
  const reserved = reservedMap(spec);
  // zigzag placement, two columns at a time from the right, skipping the vertical timing column
  let bit = 0;
  const total = codewords.length * 8;
  for (let right = n - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k++) {
      const y = up ? n - 1 - k : k;
      for (const x of [right, right - 1]) {
        if (reserved[y]![x]!) continue;
        base[y]![x] = bit < total && ((codewords[bit >>> 3]! >>> (7 - (bit & 7))) & 1) === 1;
        bit++;
      }
    }
  }
  let best: boolean[][] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    const trial = base.map((row) => [...row]);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) if (!reserved[y]![x]! && MASKS[mask]!(y, x)) trial[y]![x] = !trial[y]![x];
    writeFormat(trial, mask);
    const score = penalty(trial);
    if (score < bestScore) {
      best = trial;
      bestScore = score;
    }
  }
  return { size: n, modules: best! };
}

/** One SVG path: each horizontal run of dark modules becomes a rectangle. `quiet` modules of light margin surround it. */
export function toPath(q: QrMatrix, quiet = 4): { d: string; viewBox: number } {
  const parts: string[] = [];
  for (let y = 0; y < q.size; y++) {
    let x = 0;
    while (x < q.size) {
      if (!q.modules[y]![x]!) {
        x++;
        continue;
      }
      const start = x;
      while (x < q.size && q.modules[y]![x]!) x++;
      parts.push(`M${start + quiet} ${y + quiet}h${x - start}v1h${start - x}z`);
    }
  }
  return { d: parts.join(''), viewBox: q.size + quiet * 2 };
}
