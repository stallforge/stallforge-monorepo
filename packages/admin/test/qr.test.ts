import assert from 'node:assert/strict';
import test from 'node:test';
import type { QrMatrix } from '../src/security/qr.ts';
import { encode, pickVersion, QrError, rsGenerator, rsRemainder, toPath } from '../src/security/qr.ts';
import { FORMAT_M, VERSION_INFO, VERSIONS_M } from '../src/security/qr-tables.ts';

// ---- In-test decoder (not shipped). It shares only the published tables with the encoder. ----

const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
const gmul = (a: number, b: number) => (a && b ? EXP[(LOG[a]! + LOG[b]!) % 255]! : 0);

export function decode(q: QrMatrix): { text: string; mask: number; version: number; syndromesZero: boolean } {
  const n = q.size;
  const m = q.modules;
  const version = (n - 17) / 4;
  const spec = VERSIONS_M.find((s) => s.version === version)!;
  // format bits, first copy: column 8 rows 0 to 5, then (7,8), (8,8), (8,7), then row 8 columns 5 to 0
  const bits: boolean[] = [];
  for (let i = 0; i <= 5; i++) bits.push(m[i]![8]!);
  bits.push(m[7]![8]!, m[8]![8]!, m[8]![7]!);
  for (let i = 9; i < 15; i++) bits.push(m[8]![14 - i]!);
  const format = bits.reduce((acc, b, i) => acc | ((b ? 1 : 0) << i), 0);
  const mask = FORMAT_M.indexOf(format);
  if (mask < 0) throw new Error('format information not recognised');
  const fn = [
    (y: number, x: number) => (y + x) % 2 === 0,
    (y: number) => y % 2 === 0,
    (_y: number, x: number) => x % 3 === 0,
    (y: number, x: number) => (y + x) % 3 === 0,
    (y: number, x: number) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
    (y: number, x: number) => ((y * x) % 2) + ((y * x) % 3) === 0,
    (y: number, x: number) => (((y * x) % 2) + ((y * x) % 3)) % 2 === 0,
    (y: number, x: number) => (((y + x) % 2) + ((y * x) % 3)) % 2 === 0,
  ][mask]!;
  // function patterns, drawn here independently of the encoder
  const fixed = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const box = (y0: number, x0: number, h: number, w: number) => {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) if (y >= 0 && y < n && x >= 0 && x < n) fixed[y]![x] = true;
  };
  box(0, 0, 9, 9);
  box(0, n - 8, 9, 8);
  box(n - 8, 0, 8, 9);
  box(6, 0, 1, n);
  box(0, 6, n, 1);
  const last = spec.align.at(-1);
  for (const cy of spec.align)
    for (const cx of spec.align) {
      if ((cy === 6 && cx === 6) || (cy === 6 && cx === last) || (cx === 6 && cy === last)) continue;
      box(cy - 2, cx - 2, 5, 5);
    }
  if (version >= 7) {
    box(0, n - 11, 6, 3);
    box(n - 11, 0, 3, 6);
  }
  const stream: number[] = [];
  let acc = 0;
  let count = 0;
  for (let right = n - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k++) {
      const y = up ? n - 1 - k : k;
      for (const x of [right, right - 1]) {
        if (fixed[y]![x]!) continue;
        const bit = m[y]![x]! !== fn(y, x);
        acc = (acc << 1) | (bit ? 1 : 0);
        if (++count === 8) {
          stream.push(acc);
          acc = 0;
          count = 0;
        }
      }
    }
  }
  // split back into blocks
  const sizes = spec.groups.flatMap(([c, s]) => Array<number>(c).fill(s));
  const blocks = sizes.map(() => [] as number[]);
  const longest = Math.max(...sizes);
  let p = 0;
  for (let i = 0; i < longest; i++)
    for (let b = 0; b < blocks.length; b++) if (i < sizes[b]!) blocks[b]!.push(stream[p++]!);
  const ecs = sizes.map(() => [] as number[]);
  for (let i = 0; i < spec.ecPerBlock; i++) for (let b = 0; b < blocks.length; b++) ecs[b]!.push(stream[p++]!);
  let syndromesZero = true;
  for (let b = 0; b < blocks.length; b++) {
    const word = [...blocks[b]!, ...ecs[b]!];
    for (let i = 0; i < spec.ecPerBlock; i++) {
      let s = 0;
      for (const c of word) s = gmul(s, EXP[i]!) ^ c;
      if (s !== 0) syndromesZero = false;
    }
  }
  const data = blocks.flat();
  let bitPos = 0;
  const read = (k: number) => {
    let v = 0;
    for (let i = 0; i < k; i++, bitPos++) v = (v << 1) | ((data[bitPos >>> 3]! >>> (7 - (bitPos & 7))) & 1);
    return v;
  };
  if (read(4) !== 0b0100) throw new Error('not byte mode');
  const len = read(version < 10 ? 8 : 16);
  const out = Uint8Array.from({ length: len }, () => read(8));
  return { text: new TextDecoder().decode(out), mask, version, syndromesZero };
}

// ---- Cases ----
const EXPONENTS_10 = [0, 251, 67, 46, 61, 118, 70, 64, 94, 32, 45]; // published generator polynomial for 10 check codewords

test('the Reed-Solomon generator for 10 check codewords equals the published polynomial', () => {
  const antilog = new Map<number, number>();
  for (let i = 0, x = 1; i < 255; i++, x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)) antilog.set(x & 0xff, i);
  assert.deepEqual(
    [...rsGenerator(10)].map((v) => antilog.get(v)),
    EXPONENTS_10,
  );
});

test('check codewords reproduce the published worked example for version 1, level M', () => {
  const data = Uint8Array.from([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]);
  assert.deepEqual([...rsRemainder(data, 10)], [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('format information for all eight masks at level M equals the standard table', () => {
  const bch = (v: number) => {
    let r = v << 10;
    for (let i = 14; i >= 10; i--) if ((r >>> i) & 1) r ^= 0x537 << (i - 10);
    return r;
  };
  for (let mask = 0; mask < 8; mask++)
    assert.equal(((((0 << 3) | mask) << 10) | bch((0 << 3) | mask)) ^ 0x5412, FORMAT_M[mask]);
});

test('version information for versions 7 to 10 equals the BCH code of the version number', () => {
  const bch = (v: number) => {
    let r = v << 12;
    for (let i = 17; i >= 12; i--) if ((r >>> i) & 1) r ^= 0x1f25 << (i - 12);
    return (v << 12) | r;
  };
  for (const v of [7, 8, 9, 10]) assert.equal(bch(v), VERSION_INFO[v]);
});

test('the smallest version that fits is chosen and the limits are exact', () => {
  assert.equal(pickVersion(14).version, 1);
  assert.equal(pickVersion(15).version, 2);
  assert.equal(pickVersion(180).version, 9);
  assert.equal(pickVersion(181).version, 10);
  assert.equal(pickVersion(213).version, 10);
});

test('text over capacity throws too_long', () => {
  assert.throws(
    () => encode('x'.repeat(214)),
    (e: unknown) => e instanceof QrError && e.code === 'too_long',
  );
});

test('finder, separator, timing and the dark module sit where the standard puts them', () => {
  const { size: n, modules: m } = encode('hello');
  assert.equal(n, 21);
  for (const [top, left] of [
    [0, 0],
    [0, n - 7],
    [n - 7, 0],
  ] as const) {
    for (let y = 0; y < 7; y++)
      for (let x = 0; x < 7; x++) {
        const ring = Math.max(Math.abs(y - 3), Math.abs(x - 3));
        assert.equal(m[top + y]![left + x], ring !== 2);
      }
  }
  for (let i = 0; i < 8; i++) assert.equal(m[7]![i], false); // separator under the top-left finder
  for (let i = 8; i < n - 8; i++) {
    assert.equal(m[6]![i], i % 2 === 0);
    assert.equal(m[i]![6], i % 2 === 0);
  }
  assert.equal(m[n - 8]![8], true);
});

const inputs = [
  'a',
  'x'.repeat(14),
  'x'.repeat(15),
  'otpauth://totp/Store:owner@example.test?secret=JBSWY3DPEHPK3PXP&issuer=Store&algorithm=SHA1&digits=6&period=30',
  'z'.repeat(62),
  'k'.repeat(120),
  'é€ 日本語 text',
  'm'.repeat(150),
  'r'.repeat(180),
  'r'.repeat(181),
  'v'.repeat(213),
  'D'.repeat(84),
];
for (const text of inputs) {
  test(`round trip of ${new TextEncoder().encode(text).length} bytes decodes to the same text with zero syndromes`, () => {
    const out = decode(encode(text));
    assert.equal(out.syndromesZero, true);
    assert.equal(out.text, text);
  });
}

test('the SVG path is one string with a four module quiet zone and no NaN', () => {
  const q = encode('hello');
  const { d, viewBox } = toPath(q, 4);
  assert.equal(viewBox, q.size + 8);
  assert.equal(/NaN|undefined/.test(d), false);
  assert.ok(d.startsWith('M'));
});

test('every version from 1 to 10 is reached by some input length and its matrix size follows 17 + 4 * version', () => {
  const firstLength = new Map<number, number>();
  for (let length = 1; length <= 213; length++) {
    const v = pickVersion(length).version;
    if (!firstLength.has(v)) firstLength.set(v, length);
  }
  assert.deepEqual([...firstLength.keys()], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const [version, length] of firstLength) {
    const q = encode('q'.repeat(length));
    assert.equal(q.size, 17 + 4 * version);
    assert.equal(decode(q).text, 'q'.repeat(length));
  }
});

test('the same input always gives the same matrix', () => {
  assert.deepEqual(encode('otpauth://totp/a?secret=ABC'), encode('otpauth://totp/a?secret=ABC'));
});

test('different inputs of the same length give different matrices', () => {
  assert.notDeepEqual(encode('aaaaaaaa').modules, encode('aaaaaaab').modules);
});

test('the too_long error is a QrError and names the capacity', () => {
  try {
    encode('x'.repeat(300));
    assert.fail('expected a throw');
  } catch (e) {
    assert.ok(e instanceof QrError);
    assert.equal(e.code, 'too_long');
    assert.match(e.message, /213/);
  }
});
