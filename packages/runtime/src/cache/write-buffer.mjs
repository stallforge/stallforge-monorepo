// Batches low-value writes. A kind must declare lowValue: true; money and security data are never buffered. Writes to the same
// key coalesce to the last value. A failed flush is counted and dropped, which is why only low-value data may use it.
export function createWriteBuffer({ kinds, maxEntries = 1000, intervalMs = 5000, onError = () => {} }) {
  for (const [name, spec] of Object.entries(kinds)) {
    if (spec?.lowValue !== true || typeof spec.flush !== 'function') {
      throw new TypeError(
        `write buffer kind "${name}" must declare lowValue: true and a flush function; money and security data are never buffered`,
      );
    }
  }
  const pending = new Map();
  const counts = { flushed: 0, failed: 0, dropped: 0 };
  let size = 0;
  let timer = null;
  let closed = false;
  let running = Promise.resolve();

  async function drain() {
    const batches = [...pending].map(([kind, map]) => [kind, [...map]]);
    pending.clear();
    size = 0;
    for (const [kind, items] of batches) {
      try {
        await kinds[kind].flush(items);
        counts.flushed += items.length;
      } catch (error) {
        counts.failed += items.length;
        try {
          onError(kind, error);
        } catch {
          // a failing error hook must not stop later kinds from flushing
        }
      }
    }
  }
  const flush = () => (running = running.then(drain));

  return {
    add(kind, key, value) {
      if (!Object.hasOwn(kinds, kind)) throw new TypeError(`write buffer kind "${kind}" is not registered`);
      if (closed) {
        counts.dropped += 1;
        return false;
      }
      let map = pending.get(kind);
      if (map === undefined) {
        map = new Map();
        pending.set(kind, map);
      }
      if (!map.has(key)) size += 1;
      map.set(key, value);
      if (size >= maxEntries) void flush();
      else if (timer === null && intervalMs > 0) {
        timer = setInterval(() => void flush(), intervalMs);
        timer.unref();
      }
      return true;
    },
    flush,
    async close() {
      closed = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      await flush();
    },
    stats: () => ({ pending: size, ...counts }),
  };
}
