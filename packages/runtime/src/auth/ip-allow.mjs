// The admin address allow-list: parse entries, match an address, read the stored list with a one-second cache.
import net from 'node:net';
import { HttpError } from '../http/errors.mjs';

export const ADMIN_IP_ALLOWLIST_SETTING = Object.freeze({ owner: 'core', key: 'security.admin_ip_allowlist' });
export const MAX_ENTRIES = 50;
export const IP_REFUSAL_MESSAGE = 'Your address is not allowed to use the admin.';

export class AllowlistError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AllowlistError';
    this.code = 'bad_input';
  }
}

function parseEntry(raw) {
  const entry = typeof raw === 'string' ? raw.trim() : '';
  const [address, bits, ...extra] = entry.split('/');
  const family = net.isIPv6(address) ? 'ipv6' : net.isIPv4(address) ? 'ipv4' : null;
  // A scheme, a host name, a port and an IPv6 zone all fail here: net.isIPv4 and net.isIPv6 accept plain addresses only,
  // and the zone check covers the one form isIPv6 allows.
  if (family === null || extra.length > 0 || address.includes('%'))
    throw new AllowlistError(`"${entry.slice(0, 64)}" is not an address or a CIDR range.`);
  if (bits === undefined) return { entry, family, address, prefix: null };
  const max = family === 'ipv4' ? 32 : 128;
  if (!/^\d{1,3}$/.test(bits) || Number(bits) > max)
    throw new AllowlistError(`"${entry.slice(0, 64)}" has a prefix length outside 0 to ${max}.`);
  return { entry, family, address, prefix: Number(bits) };
}

/** Entries as an array of strings. Blanks are dropped; more than 50 is refused; each entry is checked. */
export function parseEntries(list) {
  const entries = list.map((item) => (typeof item === 'string' ? item.trim() : item)).filter((item) => item !== '');
  if (entries.length > MAX_ENTRIES) throw new AllowlistError(`The list holds at most ${MAX_ENTRIES} entries.`);
  return Object.freeze(entries.map((item) => parseEntry(item).entry));
}

/** The stored form: comma separated text. Unset and empty both mean no enforcement. */
export function parseAllowlist(text) {
  if (text === undefined || text === null) return Object.freeze([]);
  if (typeof text !== 'string') throw new AllowlistError('The stored allow-list is not text.');
  return parseEntries(text.split(','));
}

const compiled = new WeakMap();
function compile(entries) {
  let list = compiled.get(entries);
  if (list === undefined) {
    list = new net.BlockList();
    for (const raw of entries) {
      const { family, address, prefix } = parseEntry(raw);
      if (prefix === null) list.addAddress(address, family);
      else list.addSubnet(address, prefix, family);
    }
    compiled.set(entries, list);
  }
  return list;
}

/** Empty list: everyone. Otherwise only a parseable address inside an entry. IPv4-mapped IPv6 matches IPv4 entries. */
export function isAllowed(entries, address) {
  if (entries.length === 0) return true;
  if (typeof address !== 'string' || address.includes('%') || net.isIP(address) === 0) return false;
  return compile(entries).check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');
}

export function createAllowlistReader({ store, settings, now = Date.now, ttlMs = 1000 }) {
  let held = null;
  let generation = 0;
  return Object.freeze({
    async entries() {
      const at = now();
      if (held !== null && at - held.at < ttlMs) return held.entries;
      const seen = generation;
      const entries = parseAllowlist(await settings.get(store, { ...ADMIN_IP_ALLOWLIST_SETTING }));
      if (seen === generation) held = { at, entries };
      return entries;
    },
    clear() {
      held = null;
      generation += 1;
    },
  });
}

const STAFF_TYPES = new Set(['staff', 'partner']);

/** The check handed to the authenticator and to sign-in. API keys and customer sessions never reach it. */
export function createIpAllowed(reader) {
  return async function ipAllowed({ type, ip }) {
    if (!STAFF_TYPES.has(type)) return true;
    let entries;
    try {
      entries = await reader.entries();
    } catch {
      return false;
    }
    return isAllowed(entries, ip ?? null);
  };
}

/**
 * One fixed message for every case: nothing about accounts, nothing about the list. The caller's own address rides in the
 * details so the sign-in screen can say which address to add; it is the same for a known and an unknown email.
 */
export const ipNotAllowed = (ip) =>
  new HttpError('forbidden', IP_REFUSAL_MESSAGE, { details: { reason: 'ip_not_allowed', address: ip ?? null } });
