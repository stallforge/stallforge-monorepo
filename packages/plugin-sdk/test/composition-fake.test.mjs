import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPlugin } from '../src/loader.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

const code = (expected) => (error) => error.code === expected;

const table = {
  name: 'items',
  columns: [
    { name: 'title', type: 'text' },
    { name: 'ref_id', type: 'text', nullable: true },
  ],
};

async function loadNamed(fixture, { name, capabilities, extra = {}, handlersSource }) {
  const manifest = baseManifest({
    name,
    entry: 'index.mjs',
    capabilities,
    ...extra,
  });
  const dir = makePluginDir({
    manifest,
    files: {
      'index.mjs': handlersSource,
    },
  });
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  return loaded;
}

test('a plugin without plugins:call gets capability_denied from sdk.plugins.call', async () => {
  const fixture = createFixture();
  const loaded = await loadNamed(fixture, {
    name: 'caller',
    capabilities: ['data:own'],
    handlersSource: `
      export const handlers = {};
      export default { async activate() {} };
    `,
  });
  await assert.rejects(
    () => loaded.plugin.sdk.plugins.call({ plugin: 'other', service: 'quote', input: {} }),
    code('capability_denied'),
  );
});

test('plugins.call reaches a declared dependency service and denies undeclared ones', async () => {
  const fixture = createFixture();
  await loadNamed(fixture, {
    name: 'catalog',
    capabilities: ['data:own'],
    extra: {
      services: [{ name: 'quote', handler: 'quote' }],
    },
    handlersSource: `
      export const handlers = {
        async quote(input) {
          return { ok: true, sku: input.sku };
        },
      };
      export default { async activate() {} };
    `,
  });
  const caller = await loadNamed(fixture, {
    name: 'cart',
    capabilities: ['plugins:call'],
    extra: {
      dependencies: [{ plugin: 'catalog', range: '^0.1.0' }],
    },
    handlersSource: `
      export const handlers = {};
      export default { async activate() {} };
    `,
  });
  const result = await caller.plugin.sdk.plugins.call({
    plugin: 'catalog',
    service: 'quote',
    input: { sku: 'sku-1' },
  });
  assert.deepEqual(result, { ok: true, sku: 'sku-1' });
  await assert.rejects(
    () => caller.plugin.sdk.plugins.call({ plugin: 'catalog', service: 'missing', input: {} }),
    code('not_found'),
  );
  await assert.rejects(
    () => caller.plugin.sdk.plugins.call({ plugin: 'inventory', service: 'quote', input: {} }),
    code('capability_denied'),
  );
});

test('slots.call reaches the slot claimant and multi mode needs provider', async () => {
  const fixture = createFixture();
  await loadNamed(fixture, {
    name: 'manual-pay',
    capabilities: ['data:own'],
    extra: {
      slots: [{ slot: 'payment', mode: 'multi' }],
    },
    handlersSource: `
      export const handlers = {
        async createSession(input) {
          return { session_id: 's1', echo: input.amount };
        },
      };
      export default { async activate() {} };
    `,
  });
  const caller = await loadNamed(fixture, {
    name: 'checkout',
    capabilities: ['slots:call'],
    handlersSource: `
      export const handlers = {};
      export default { async activate() {} };
    `,
  });
  await assert.rejects(
    () =>
      caller.plugin.sdk.slots.call({
        slot: 'payment',
        handler: 'createSession',
        input: { amount: '100' },
      }),
    code('bad_input'),
  );
  const result = await caller.plugin.sdk.slots.call({
    slot: 'payment',
    handler: 'createSession',
    input: { amount: '100' },
    provider: 'manual-pay',
  });
  assert.deepEqual(result, { session_id: 's1', echo: '100' });
});

test('nested call chains deeper than 8 fail with unavailable naming the depth limit', async () => {
  const fixture = createFixture();
  const pingSource = `
    export const handlers = {
      async bounce(input, ctx) {
        return ctx.sdk.plugins.call({
          plugin: input.peer,
          service: 'bounce',
          input: { peer: input.self, self: input.peer, hops: (input.hops ?? 0) + 1 },
        });
      },
    };
    export default { async activate() {} };
  `;
  await loadNamed(fixture, {
    name: 'alpha',
    capabilities: ['plugins:call'],
    extra: {
      dependencies: [{ plugin: 'beta', range: '^0.1.0' }],
      services: [{ name: 'bounce', handler: 'bounce' }],
    },
    handlersSource: pingSource,
  });
  await loadNamed(fixture, {
    name: 'beta',
    capabilities: ['plugins:call'],
    extra: {
      dependencies: [{ plugin: 'alpha', range: '^0.1.0' }],
      services: [{ name: 'bounce', handler: 'bounce' }],
    },
    handlersSource: pingSource,
  });
  const starter = await loadNamed(fixture, {
    name: 'starter',
    capabilities: ['plugins:call'],
    extra: {
      dependencies: [{ plugin: 'alpha', range: '^0.1.0' }],
    },
    handlersSource: `
      export const handlers = {};
      export default { async activate() {} };
    `,
  });
  await assert.rejects(
    () =>
      starter.plugin.sdk.plugins.call({
        plugin: 'alpha',
        service: 'bounce',
        input: { peer: 'beta', self: 'alpha', hops: 0 },
      }),
    (error) => error.code === 'unavailable' && /depth|8/.test(error.message),
  );
});

test('a plugin cannot insert into another plugin table but may store a foreign id', async () => {
  const fixture = createFixture();
  const owner = await loadNamed(fixture, {
    name: 'catalog',
    capabilities: ['data:own'],
    extra: { tables: [table] },
    handlersSource: `
      export const handlers = {};
      export default { async activate() {} };
    `,
  });
  const other = await loadNamed(fixture, {
    name: 'cart',
    capabilities: ['data:own'],
    extra: {
      tables: [
        {
          name: 'lines',
          columns: [
            { name: 'item_id', type: 'text' },
            { name: 'qty', type: 'integer' },
          ],
        },
      ],
    },
    handlersSource: `
      export const handlers = {};
      export default { async activate() {} };
    `,
  });
  const owned = await owner.plugin.sdk.data.insert({ table: 'items', row: { title: 'Mug' } });
  await assert.rejects(
    () => other.plugin.sdk.data.insert({ table: 'items', row: { title: 'Nope' } }),
    code('bad_input'),
  );
  const line = await other.plugin.sdk.data.insert({
    table: 'lines',
    row: { item_id: owned.id, qty: 1 },
  });
  assert.equal(line.item_id, owned.id);
});

const notifierSource = (name, channel) => `
  export const handlers = {
    async describe() { return { channels: ['${channel}'] }; },
    async send() { return { message_id: '${name}', status: 'queued' }; },
    async getStatus() { return { status: 'sent', reason: '${name}' }; },
  };
  export default { async activate() {} };
`;

async function notificationWorld(names) {
  const fixture = createFixture();
  const scopes = { 'any-notify': undefined, 'feed-notify': 'feed', 'email-notify': 'email' };
  for (const name of names) {
    const scopeValue = scopes[name];
    await loadNamed(fixture, {
      name,
      capabilities: [],
      extra: {
        slots: [
          scopeValue === undefined
            ? { slot: 'notification', mode: 'exclusive' }
            : { slot: 'notification', mode: 'exclusive', scope_value: scopeValue },
        ],
      },
      handlersSource: notifierSource(name, scopeValue ?? 'any'),
    });
  }
  const caller = await loadNamed(fixture, {
    name: 'notify-core',
    capabilities: ['slots:call'],
    handlersSource: `
      export const handlers = {};
      export default { async activate() {} };
    `,
  });
  const call = (args) => caller.plugin.sdk.slots.call(args);
  const send = (channel, extra = {}) =>
    call({
      slot: 'notification',
      handler: 'send',
      input: { channel, to: 'buyer@example.test', subject: 'Hi', body_text: 'Hello' },
      ...extra,
    });
  return { call, send };
}

test('fake host: exact channel claimant beats the unscoped claimant', async () => {
  const { send } = await notificationWorld(['any-notify', 'feed-notify', 'email-notify']);
  assert.equal((await send('email')).message_id, 'email-notify');
  assert.equal((await send('feed')).message_id, 'feed-notify');
});

test('fake host: unscoped claim answers any channel', async () => {
  const { send } = await notificationWorld(['feed-notify', 'any-notify']);
  assert.equal((await send('sms')).message_id, 'any-notify');
});

test('fake host: unmatched channel returns not_found', async () => {
  const { send } = await notificationWorld(['feed-notify', 'email-notify']);
  await assert.rejects(() => send('sms'), code('not_found'));
});

test('fake host: named provider reaches a non-first claimant', async () => {
  const { call } = await notificationWorld(['feed-notify', 'email-notify']);
  const status = await call({
    slot: 'notification',
    handler: 'getStatus',
    provider: 'email-notify',
    input: { message_id: 'm1' },
  });
  assert.equal(status.reason, 'email-notify');
});

test('fake host: a named provider must serve the channel, exactly or unscoped', async () => {
  const { send } = await notificationWorld(['any-notify', 'feed-notify', 'email-notify']);
  await assert.rejects(() => send('email', { provider: 'feed-notify' }), code('not_found'));
  assert.equal((await send('email', { provider: 'any-notify' })).message_id, 'any-notify');
  assert.equal((await send('email', { provider: 'email-notify' })).message_id, 'email-notify');
});
