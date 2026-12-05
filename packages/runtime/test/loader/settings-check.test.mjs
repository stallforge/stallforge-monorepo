import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkSettings } from '../../src/loader/settings-check.mjs';
import { makeParts } from './helpers.mjs';

const SYSTEM = { type: 'system' };

describe('settings check', () => {
  let parts;
  beforeEach(async () => {
    parts = await makeParts();
  });
  afterEach(async () => {
    delete process.env.LOADER_PROBE_VALUE;
    await parts.close();
  });
  const check = (settings) =>
    checkSettings({
      manifest: { name: 'p', settings },
      store: parts.store,
      settings: parts.settings,
      vault: parts.vault,
    });
  const put = (key, value) =>
    parts.store.transaction((tx) => parts.settings.set(tx, { owner: 'p', key, value, actor: SYSTEM }));

  it('reports a missing required setting and accepts a declared default', async () => {
    const missing = await check([{ key: 'region', type: 'string', required: true }]);
    assert.deepEqual([missing.ok, missing.missing], [false, ['region']]);
    const defaulted = await check([{ key: 'region', type: 'string', required: true, default: 'eu' }]);
    assert.deepEqual([defaulted.ok, defaulted.values], [true, { region: 'eu' }]);
  });

  it('prefers a stored value to the default and checks its type', async () => {
    await put('retries', 3);
    assert.deepEqual((await check([{ key: 'retries', type: 'number', default: 1 }])).values, { retries: 3 });
    await put('mode', 'fast');
    const result = await check([
      { key: 'mode', type: 'enum', values: ['test', 'live'] },
      { key: 'retries', type: 'boolean' },
    ]);
    assert.deepEqual(
      result.invalid.map((item) => item.key),
      ['mode', 'retries'],
    );
    assert.equal(result.ok, false);
  });

  it('counts a secret as present once the vault holds it and never returns its value', async () => {
    const declared = [{ key: 'api_key', type: 'secret', required: true }];
    assert.deepEqual((await check(declared)).missing, ['api_key']);
    await parts.store.transaction((tx) =>
      parts.vault.put(tx, { owner: 'p', name: 'api_key', plaintext: 'value-held-in-vault' }),
    );
    const result = await check(declared);
    assert.deepEqual([result.ok, result.values], [true, {}]);
  });

  it('never reads the environment variable a manifest names', async () => {
    process.env.LOADER_PROBE_VALUE = 'from-the-environment';
    const result = await check([{ key: 'region', type: 'string', env: 'LOADER_PROBE_VALUE', default: 'eu' }]);
    assert.deepEqual(result.values, { region: 'eu' });
  });
});
