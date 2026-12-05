// Reference plugin for the lock slot: in-memory locks. Expiry is ignored, which the rules allow for a short test run.
const locks = new Map();
let counter = 0;

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async acquire({ name, owner }) {
    if (locks.has(name)) return { acquired: false, token: null };
    counter += 1;
    const token = `t${counter}`;
    locks.set(name, { owner, token });
    return { acquired: true, token };
  },
  async release({ name, token }) {
    if (locks.get(name)?.token !== token) return { released: false };
    locks.delete(name);
    return { released: true };
  },
  async extend({ name, token }) {
    return { extended: locks.get(name)?.token === token };
  },
};
