// Reference plugin for the audit-sink slot: remembers the ids of the entries it accepted.
const seen = new Set();

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async write({ entries }) {
    let accepted = 0;
    for (const entry of entries) {
      if (!seen.has(entry.id)) {
        seen.add(entry.id);
        accepted += 1;
      }
    }
    return { accepted };
  },
  async stats() {
    return { received: seen.size };
  },
};
