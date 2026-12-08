export type Entry = { family: 4 | 6; value: bigint; prefix: number };
export type LineError = { line: number; value: string };

function parseV4(text: string): bigint | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let out = 0n;
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255) return null;
    out = (out << 8n) | BigInt(p);
  }
  return out;
}

function parseV6(text: string): bigint | null {
  if (text.includes('%') || !/^[0-9a-fA-F:.]+$/.test(text)) return null;
  let head = text;
  let tail: bigint[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const dotted = v4[1];
    if (dotted === undefined) return null;
    const n = parseV4(dotted);
    if (n === null) return null;
    head = `${text.slice(0, v4.index)}${((n >> 16n) & 0xffffn).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const groups = (s: string): bigint[] | null => {
    if (s === '') return [];
    const out: bigint[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(BigInt(`0x${g}`));
    }
    return out;
  };
  const left = groups(halves[0] ?? '');
  const right = halves.length === 2 ? groups(halves[1] ?? '') : [];
  if (left === null || right === null) return null;
  tail = right;
  const missing = 8 - left.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...left, ...Array<bigint>(halves.length === 2 ? missing : 0).fill(0n), ...tail];
  return all.reduce((acc, g) => (acc << 16n) | g, 0n);
}

/** One address or one CIDR range. Hosts, schemes, ports, zones and comments are refused. */
export function parseEntry(text: string): Entry | null {
  const t = text.trim();
  if (t === '' || t.length > 60) return null;
  const [addr, len, ...rest] = t.split('/');
  if (rest.length > 0 || addr === undefined) return null;
  const v4 = parseV4(addr);
  const v6 = v4 === null ? parseV6(addr) : null;
  const family = v4 !== null ? 4 : v6 !== null ? 6 : null;
  if (family === null) return null;
  const max = family === 4 ? 32 : 128;
  if (len !== undefined && !/^(0|[1-9]\d{0,2})$/.test(len)) return null;
  const prefix = len === undefined ? max : Number(len);
  if (prefix > max) return null;
  const value = v4 ?? v6;
  if (value === null) return null;
  return { family, value, prefix };
}

/** One entry per line, blank lines ignored. The page never sends a list that has an error. */
export function parseList(text: string): { entries: string[]; errors: LineError[] } {
  const entries: string[] = [];
  const errors: LineError[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const value = raw.trim();
    if (value === '') return;
    if (parseEntry(value) === null) errors.push({ line: i + 1, value });
    else entries.push(value);
  });
  if (entries.length > 50) errors.push({ line: 51, value: 'too_many' });
  return { entries, errors };
}

const V4_MAPPED = 0xffff00000000n;
export function contains(entry: Entry, address: string): boolean {
  let family: 4 | 6;
  let value: bigint;
  const v4 = parseV4(address);
  if (v4 !== null) {
    family = 4;
    value = v4;
  } else {
    const v6 = parseV6(address);
    if (v6 === null) return false;
    // An IPv4-mapped IPv6 address matches IPv4 entries, as the server does.
    if (entry.family === 4 && v6 >> 32n === V4_MAPPED >> 32n) {
      family = 4;
      value = v6 & 0xffffffffn;
    } else {
      family = 6;
      value = v6;
    }
  }
  if (family !== entry.family) return false;
  const bits = BigInt(family === 4 ? 32 : 128);
  const shift = bits - BigInt(entry.prefix);
  return value >> shift === entry.value >> shift;
}

/** True when a non-empty list leaves the observed address out. An empty list means no restriction. */
export function excludesAddress(entries: readonly string[], address: string | null): boolean {
  if (entries.length === 0) return false;
  if (address === null) return true;
  return !entries.some((e) => {
    const parsed = parseEntry(e);
    return parsed !== null && contains(parsed, address);
  });
}
