// Channel routing through a real kernel: three notification plugins in the image folder, the real loader bridge picking
// claimants by scope_value, and the host slots area dispatching to them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bootWorld } from './world.mjs';

const notifier = (name, scopeValue) => ({
  name,
  manifest: {
    slots: [
      scopeValue === undefined
        ? { slot: 'notification', mode: 'exclusive' }
        : { slot: 'notification', mode: 'exclusive', scope_value: scopeValue },
    ],
  },
  source: `
export const handlers = {
  describe: async () => ({ channels: ['${scopeValue ?? 'any'}'] }),
  send: async () => ({ message_id: '${name}', status: 'queued' }),
  getStatus: async () => ({ status: 'sent', reason: '${name}' }),
};
export default { async activate() {}, async dispose() {} };
`,
});

const ANY = notifier('any-notify', undefined);
const FEED = notifier('feed-notify', 'feed');
const EMAIL = notifier('email-notify', 'email');

const slotsOf = (h) => (args) => h.kernel.loader.host.slots.call(null, 'call', [args]);
const send = (channel, extra = {}) => ({
  slot: 'notification',
  handler: 'send',
  input: { channel, to: 'buyer@example.test', subject: 'Hi', body_text: 'Hello' },
  ...extra,
});
const codeOf = (promise) =>
  promise.then(
    () => null,
    (error) => error.code,
  );

test('channel routing with exact, unscoped and named claimants', async (t) => {
  // The unscoped plugin is listed first, so ranking (not list order) has to put exact claimants ahead of it.
  const h = await bootWorld(t, [ANY, FEED, EMAIL]);
  const slots = slotsOf(h);

  await t.test('exact channel claimant beats the unscoped claimant', async () => {
    assert.equal((await slots(send('email'))).message_id, 'email-notify');
    assert.equal((await slots(send('feed'))).message_id, 'feed-notify');
  });

  await t.test('unscoped claim answers any channel', async () => {
    assert.equal((await slots(send('sms'))).message_id, 'any-notify');
  });

  await t.test('named provider reaches a non-first claimant', async () => {
    const status = await slots({
      slot: 'notification',
      handler: 'getStatus',
      provider: 'email-notify',
      input: { message_id: 'm1' },
    });
    assert.equal(status.reason, 'email-notify');
    const described = await slots({ slot: 'notification', handler: 'describe', provider: 'feed-notify', input: {} });
    assert.deepEqual(described, { channels: ['feed'] });
  });

  await t.test('a named provider must serve the channel, exactly or unscoped', async () => {
    assert.equal(await codeOf(slots(send('email', { provider: 'feed-notify' }))), 'not_found');
    assert.equal((await slots(send('email', { provider: 'any-notify' }))).message_id, 'any-notify');
    assert.equal(await codeOf(slots(send('email', { provider: 'missing' }))), 'not_found');
  });

  await t.test('a call without channel or provider goes to the first claimant in plugin list order', async () => {
    assert.deepEqual(await slots({ slot: 'notification', handler: 'describe', input: {} }), { channels: ['any'] });
  });
});

test('unmatched channel returns not_found', async (t) => {
  const h = await bootWorld(t, [FEED, EMAIL]);
  const slots = slotsOf(h);
  assert.equal(await codeOf(slots(send('sms'))), 'not_found');
  assert.equal((await slots(send('feed'))).message_id, 'feed-notify');
});
