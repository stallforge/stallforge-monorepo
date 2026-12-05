// Reference plugin for the event-subscriber slot: handles one event name and ignores the rest. Handling is idempotent.
export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async handleEvent(envelope) {
    return { handled: envelope.name === 'order.placed' };
  },
};
