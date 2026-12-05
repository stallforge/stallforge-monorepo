import assert from 'node:assert/strict';
import { baseManifest, makePluginDir } from '../testkit.mjs';

export const LIMITS = Object.freeze({ timeoutMs: 100, blockMs: 40, breakerThreshold: 5, disposeMs: 50 });

// The source of a plugin module: handlers from text, optional lines before the default export, optional activate body.
export const mod = (body, pre = '', activate = '') =>
  `${pre}\nexport default { async activate(ctx) { ${activate} }, async dispose() {} };\nexport const handlers = {\n${body}\n};\n`;
export const spec = (name, body, manifest = {}, pre = '', activate = '') => ({
  name,
  source: mod(body, pre, activate),
  manifest,
});
export const write = ({ name, source, manifest = {} }) =>
  makePluginDir({ manifest: baseManifest({ name, entry: 'index.mjs', ...manifest }), files: { 'index.mjs': source } });

export function context(host) {
  const load = (item) => host.load(write(item));
  return {
    host,
    load,
    async up(item) {
      const result = await load(item);
      assert.equal(result.state, 'active', `load of ${item.name}: ${result.errors.join('; ')}`);
      return result;
    },
    async rejects(promise, code) {
      try {
        await promise;
      } catch (error) {
        assert.equal(error?.code, code, `expected ${code} but got ${error?.code}: ${error?.message}`);
        return error;
      }
      return assert.fail(`expected a rejection with ${code}`);
    },
  };
}
