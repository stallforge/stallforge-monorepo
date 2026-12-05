// In-process cache with the four calls of the cache slot. Bounded by a byte budget, least recently used goes first,
// every entry may carry its own life. Values are copied in and out as JSON.
export class CacheError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CacheError';
    this.code = code;
  }
}
const MAX_KEY = 200;
const MAX_TTL = 31_536_000;

export function createMemoryCache({ maxBytes = 8 * 1024 * 1024, maxValueBytes = 256 * 1024, clock = Date.now } = {}) {
  if (!Number.isInteger(maxBytes) || maxBytes < 1024)
    throw new RangeError('maxBytes must be a whole number of at least 1024');
  const entries = new Map();
  const counts = { hits: 0, misses: 0, evictions: 0, expired: 0 };
  let bytes = 0;
  const checked = (key) => {
    if (typeof key !== 'string' || key.length < 1 || key.length > MAX_KEY)
      throw new CacheError('bad_input', `a key has 1 to ${MAX_KEY} characters`);
    return key;
  };
  const drop = (key) => {
    const entry = entries.get(key);
    if (entry === undefined) return false;
    bytes -= entry.bytes;
    entries.delete(key);
    return true;
  };
  const dead = (entry) => entry.expiresAt !== null && entry.expiresAt <= clock();
  return {
    async get({ key }) {
      checked(key);
      const entry = entries.get(key);
      if (entry === undefined) {
        counts.misses += 1;
        return { found: false, value: null };
      }
      if (dead(entry)) {
        drop(key);
        counts.expired += 1;
        counts.misses += 1;
        return { found: false, value: null };
      }
      entries.delete(key);
      entries.set(key, entry);
      counts.hits += 1;
      return { found: true, value: JSON.parse(entry.json) };
    },
    async set({ key, value, ttl_seconds: ttl }) {
      checked(key);
      if (ttl !== undefined && (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL))
        throw new CacheError('bad_input', `ttl_seconds is a whole number from 1 to ${MAX_TTL}`);
      const json = JSON.stringify(value);
      if (json === undefined) throw new CacheError('bad_input', 'the value must be plain data');
      const size = (key.length + json.length) * 2 + 64;
      if (json.length > maxValueBytes || size > maxBytes)
        throw new CacheError('payload_too_large', 'the value is larger than the cache accepts');
      drop(key);
      entries.set(key, { json, bytes: size, expiresAt: ttl === undefined ? null : clock() + ttl * 1000 });
      bytes += size;
      while (bytes > maxBytes) {
        drop(entries.keys().next().value);
        counts.evictions += 1;
      }
      return { stored: true };
    },
    async delete({ key }) {
      checked(key);
      return { deleted: drop(key) };
    },
    async clear({ prefix } = {}) {
      let removed = 0;
      for (const key of [...entries.keys()]) {
        if (prefix === undefined || key.startsWith(prefix)) {
          drop(key);
          removed += 1;
        }
      }
      return { removed };
    },
    sweep() {
      let removed = 0;
      for (const [key, entry] of [...entries]) {
        if (dead(entry)) {
          drop(key);
          removed += 1;
        }
      }
      counts.expired += removed;
      return removed;
    },
    stats: () => ({ entries: entries.size, bytes, maxBytes, ...counts }),
  };
}
