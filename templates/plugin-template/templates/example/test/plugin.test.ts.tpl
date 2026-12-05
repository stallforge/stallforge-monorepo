import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '__SDK_PACKAGE__/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the hello route greets by name and emits one event', async () => {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    const answer = await host.callRoute('__PLUGIN_NAME__', { method: 'GET', path: '/hello', params: {}, query: { name: 'Ada' }, headers: {}, body: null });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body, { greeting: 'Hello, Ada.' });
    const event = (await host.emitted()).find((item) => item.name === 'example.greeted');
    assert.deepEqual(event?.payload, { who: 'Ada' });
    assert.equal((await host.audit()).filter((row) => row.outcome === 'denied').length, 0);
  } finally {
    await host.close();
  }
});
