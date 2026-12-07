// Registration-time URL and IP-literal checks only.
// These checks give immediate feedback on invalid webhook URLs at registration,
// and cannot inspect what a hostname resolves to at delivery time.
// The host network guard is what protects outbound delivery (public addresses only, pinned connections).

export type UrlCheck = { ok: true; url: string; host: string } | { ok: false; reason: string };

const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.localdomain', '.home.arpa', '.lan'];

function parseV4(text: string): [number, number, number, number] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function isPrivateV4([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function parseV6(raw: string): number[] | null {
  let inner = raw;
  if (inner.startsWith('[') || inner.endsWith(']')) {
    if (!inner.startsWith('[') || !inner.endsWith(']')) return null;
    inner = inner.slice(1, -1);
  }
  const zoneIdx = inner.indexOf('%');
  if (zoneIdx !== -1) {
    if (zoneIdx === 0 || zoneIdx === inner.length - 1) return null;
    inner = inner.slice(0, zoneIdx);
  }
  inner = inner.toLowerCase();
  if (!inner.includes(':')) return null;

  if (inner.includes('.')) {
    const lastColon = inner.lastIndexOf(':');
    const tail = inner.slice(lastColon + 1);
    const v4 = parseV4(tail);
    if (v4 === null) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    inner = `${inner.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  let rawGroups: string[];
  if (inner.includes('::')) {
    const halves = inner.split('::');
    if (halves.length !== 2) return null;
    const left = halves[0] === '' ? [] : halves[0].split(':');
    const right = halves[1] === '' ? [] : halves[1].split(':');
    if (left.length + right.length >= 8) return null;
    const pad = new Array<string>(8 - left.length - right.length).fill('0');
    rawGroups = [...left, ...pad, ...right];
  } else {
    rawGroups = inner.split(':');
    if (rawGroups.length !== 8) return null;
  }

  const out: number[] = [];
  for (const part of rawGroups) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    out.push(Number.parseInt(part, 16));
  }
  return out;
}

function isPrivateV6(g: number[]): boolean {
  const zeros = (arr: number[]) => arr.every((x) => x === 0);
  if (zeros(g.slice(0, 6))) return true;
  if (zeros(g.slice(0, 5)) && g[5] === 0xffff) {
    return isPrivateV4([(g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff]);
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && (g[2] === 1 || zeros(g.slice(2, 6)))) return true;
  if (g[0] === 0x2002) return true;
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true;
  if (g[0] === 0x0100 && zeros(g.slice(1, 4))) return true;
  return (
    (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00
  );
}

// Fail closed: any unparseable address returns true.
export function isPrivateAddress(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0) return true;
  if (!raw.startsWith('[') && !raw.includes(':')) {
    const v4 = parseV4(raw);
    return v4 === null ? true : isPrivateV4(v4);
  }
  const v6 = parseV6(raw);
  return v6 === null ? true : isPrivateV6(v6);
}

export function validateEndpointUrl(raw: unknown): UrlCheck {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return { ok: false, reason: 'url_length' };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'url_invalid' };
  }
  if (parsed.protocol !== 'https:') return { ok: false, reason: 'https_only' };
  if (parsed.username !== '' || parsed.password !== '') return { ok: false, reason: 'userinfo' };
  if (parsed.port !== '' && parsed.port !== '443' && parsed.port !== '8443') return { ok: false, reason: 'port' };
  const host = parsed.hostname.toLowerCase();
  if (host.startsWith('[') || /^[0-9.]+$/.test(host)) {
    return { ok: false, reason: isPrivateAddress(host) ? 'private_address' : 'ip_literal' };
  }
  const bare = host.endsWith('.') ? host.slice(0, -1) : host;
  if (bare === 'localhost' || BLOCKED_SUFFIXES.some((suffix) => bare.endsWith(suffix))) {
    return { ok: false, reason: 'local_name' };
  }
  if (!bare.includes('.') || /^[0-9]+$/.test(bare.slice(bare.lastIndexOf('.') + 1))) {
    return { ok: false, reason: 'host_shape' };
  }
  return { ok: true, url: parsed.toString(), host: bare };
}
