// Reference plugin for the notification slot: records messages for the email channel and sends nothing.
const messages = new Map();
let counter = 0;
const fail = (code, message) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async describe() {
    return { channels: ['email'] };
  },
  async send({ channel, to }) {
    if (to === '') throw fail('bad_input', 'to must not be empty');
    if (channel !== 'email') throw fail('bad_input', `channel ${channel} is not served by this plugin`);
    counter += 1;
    const id = `n${counter}`;
    messages.set(id, 'sent');
    return { message_id: id, status: 'sent' };
  },
  async getStatus({ message_id }) {
    if (!messages.has(message_id)) throw fail('not_found', `message ${message_id} was not found`);
    return { status: messages.get(message_id), reason: null };
  },
};
