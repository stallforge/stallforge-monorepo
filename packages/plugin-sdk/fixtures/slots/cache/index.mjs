// Reference plugin for the cache slot: an in-memory map. Expiry is ignored, which the rules allow.
const store = new Map();

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async get({ key }) {
    return store.has(key) ? { found: true, value: store.get(key) } : { found: false, value: null };
  },
  async set({ key, value }) {
    store.set(key, value);
    return { stored: true };
  },
  async delete({ key }) {
    return { deleted: store.delete(key) };
  },
  async clear({ prefix = '' }) {
    let removed = 0;
    for (const key of [...store.keys()]) {
      if (key.startsWith(prefix)) {
        store.delete(key);
        removed += 1;
      }
    }
    return { removed };
  },
};
