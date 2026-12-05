import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebhooks } from '../../src/host/webhooks.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';

const manifest = {
  webhooks: [
    { name: 'inbound', handler: 'receive' },
    { name: 'broken', handler: 'broken' },
  ],
};
const extra = [
  'receive: async (input) => ({ status: 202, body_text: JSON.stringify({ h: Object.keys(input.headers).sort(), t: input.body_text, b: input.body_base64 }) }),',
  "broken: async () => ({ status: '200' }),",
].join('\n');
const code = (fn) =>
  Promise.resolve()
    .then(fn)
    .then(
      () => null,
      (error) => error.code,
    );

test('a webhook gets lower-case headers and the exact raw bytes, and answers with a status and a body text', async (t) => {
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  await parts.install('hooks', { manifest, source: pluginSource('hooks', { extra }) });
  const loader = await parts.makeLoader();
  await loader.loadAll();
  const hooks = createWebhooks({
    call: loader.callHandler,
    manifestOf: loader.manifestOf,
    isActive: (n) => loader.get(n)?.state === 'active',
  });
  const bytes = Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]);
  const answer = await hooks.deliver('hooks', 'inbound', {
    headers: { 'X-One': '1', 'Content-Type': 'application/octet-stream', Cookie: 'sid=1' },
    body: bytes,
  });
  assert.equal(answer.status, 202);
  const seen = JSON.parse(answer.body_text);
  assert.deepEqual(seen.h, ['content-type', 'x-one']);
  assert.equal(seen.b, bytes.toString('base64'));
  const text = await hooks.deliver('hooks', 'inbound', { headers: {}, body: 'plain text\n' });
  assert.equal(JSON.parse(text.body_text).t, 'plain text\n');
  assert.equal(await code(() => hooks.deliver('hooks', 'broken', { body: 'x' })), 'bad_webhook_response');
  assert.equal(await code(() => hooks.deliver('hooks', 'missing', { body: 'x' })), 'not_found');
  assert.equal(await code(() => hooks.deliver('nobody', 'inbound', { body: 'x' })), 'unknown_plugin');
  await loader.deactivate('hooks', { reason: 'operator' });
  assert.equal(await code(() => hooks.deliver('hooks', 'inbound', { body: 'x' })), 'unavailable');
});
