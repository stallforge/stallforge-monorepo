// In-process sliding window per key, bounded in keys and in entries per key.
export function createRateLimiter({ max, windowMs, maxKeys = 10_000, clock = Date.now }) {
  if (!Number.isInteger(max) || max < 1 || !Number.isInteger(windowMs) || windowMs < 1) {
    throw new RangeError('max and windowMs must be positive whole numbers');
  }
  const entries = new Map();
  function live(key, now) {
    const entry = entries.get(key) ?? { stamps: [], denied: false };
    entry.stamps = entry.stamps.filter((stamp) => stamp > now - windowMs);
    if (entry.stamps.length < max) entry.denied = false;
    return entry;
  }
  return {
    // `first` is true on the first refusal of a window, so callers can audit once instead of once per refused call.
    hit(key) {
      const now = clock();
      const entry = live(key, now);
      entries.delete(key);
      if (entry.stamps.length >= max) {
        const first = !entry.denied;
        entry.denied = true;
        entries.set(key, entry);
        return {
          allowed: false,
          first,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.stamps[0] + windowMs - now) / 1000)),
        };
      }
      entry.stamps.push(now);
      entries.set(key, entry);
      while (entries.size > maxKeys) entries.delete(entries.keys().next().value);
      return { allowed: true, first: false, remaining: max - entry.stamps.length };
    },
    reset: (key) => entries.delete(key),
    size: () => entries.size,
  };
}
