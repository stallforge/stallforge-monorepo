import assert from 'node:assert/strict';
import test from 'node:test';
import { adminSession } from '../kernel/helpers.mjs';
import { pluginSource } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

const make = (name, features) => ({
  name,
  manifest: { type: 'example', capabilities: [], features },
  source: pluginSource(name),
});

test('the feature registry lists the features of active plugins only, for signed-in callers', async (t) => {
  const h = await bootMixed(t, {
    image: [make('rates', ['shop.live-rates', 'shop.labels']), make('labels', ['shop.labels'])],
    data: [make('idle', ['hidden.one'])],
  });
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/api/features')).status, 401);
  const read = async () => (await (await h.call('GET', '/api/features', { token: admin.token })).json()).features;
  assert.deepEqual(await read(), [
    { name: 'shop.labels', plugins: ['labels', 'rates'] },
    { name: 'shop.live-rates', plugins: ['rates'] },
  ]);
  await h.kernel.loader.core.deactivate('labels', { reason: 'operator' });
  assert.deepEqual(await read(), [
    { name: 'shop.labels', plugins: ['rates'] },
    { name: 'shop.live-rates', plugins: ['rates'] },
  ]);
});
