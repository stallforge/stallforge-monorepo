// Reference plugin for the queue slot: in-memory queues. Delays and visibility times are ignored.
const queues = new Map();
let counter = 0;
const queueOf = (name) => {
  if (!queues.has(name)) queues.set(name, { items: [], dedupe: new Map() });
  return queues.get(name);
};

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async enqueue({ queue, payload, dedupe_key }) {
    const state = queueOf(queue);
    if (dedupe_key !== undefined && state.dedupe.has(dedupe_key))
      return { message_id: state.dedupe.get(dedupe_key), duplicate: true };
    counter += 1;
    const id = `m${counter}`;
    state.items.push({ id, payload, reserved: false, attempt: 0 });
    if (dedupe_key !== undefined) state.dedupe.set(dedupe_key, id);
    return { message_id: id, duplicate: false };
  },
  async reserve({ queue, max = 10 }) {
    const picked = queueOf(queue)
      .items.filter((item) => !item.reserved)
      .slice(0, max);
    for (const item of picked) {
      item.reserved = true;
      item.attempt += 1;
    }
    return {
      messages: picked.map((item) => ({
        message_id: item.id,
        payload: item.payload,
        attempt: item.attempt,
      })),
    };
  },
  async acknowledge({ queue, message_id }) {
    const state = queueOf(queue);
    const at = state.items.findIndex((item) => item.id === message_id && item.reserved);
    if (at < 0) return { acknowledged: false };
    state.items.splice(at, 1);
    return { acknowledged: true };
  },
  async depth({ queue }) {
    const items = queueOf(queue).items;
    return {
      ready: items.filter((item) => !item.reserved).length,
      reserved: items.filter((item) => item.reserved).length,
    };
  },
};
