// The address guard for outbound plugin calls, shared by the host and the test kit. Pure: no lookup, no socket.
import net from 'node:net';

const v4 = (text) => text.split('.').reduce((n, part) => n * 256 + Number(part), 0);

const BLOCKED_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].map(([base, bits]) => ({ start: v4(base), size: 2 ** (32 - bits) }));

const blockedV4 = (text) => {
  const n = v4(text);
  return BLOCKED_V4.some(({ start, size }) => n >= start && n < start + size);
};

/** The eight 16-bit groups of an IPv6 literal that net.isIP already accepted. */
function groups(text) {
  let rest = text.toLowerCase().replace(/%.*$/, '');
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(rest);
  if (dotted !== null) {
    const n = v4(dotted[1]);
    rest = `${rest.slice(0, dotted.index)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = rest.includes('::') ? rest.split('::') : [rest, null];
  const left = head === '' ? [] : head.split(':');
  const right = tail === null || tail === '' ? [] : tail.split(':');
  const middle = tail === null ? [] : new Array(8 - left.length - right.length).fill('0');
  return [...left, ...middle, ...right].map((part) => Number.parseInt(part, 16));
}

const zeros = (list) => list.every((x) => x === 0);

/** True for a private, reserved or otherwise non-public IP literal; false for a public one and for any non-IP text. */
export function isBlockedAddress(address) {
  const kind = net.isIP(address);
  if (kind === 4) return blockedV4(address);
  if (kind !== 6) return false;
  const g = groups(address);
  if (zeros(g.slice(0, 6))) return true;
  if (zeros(g.slice(0, 5)) && g[5] === 0xffff)
    return blockedV4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  if (g[0] === 0x64 && g[1] === 0xff9b && (g[2] === 1 || zeros(g.slice(2, 6)))) return true;
  if (g[0] === 0x2002) return true;
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true;
  if (g[0] === 0x0100 && zeros(g.slice(1, 4))) return true;
  return (
    (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00
  );
}

/** True for names that only ever point inside the machine or the local network. */
export const isBlockedHostName = (host) =>
  host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal');
