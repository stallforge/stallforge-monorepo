import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../src/manifest/validate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hello = () => JSON.parse(fs.readFileSync(path.join(root, 'fixtures/plugins/hello/plugin.json'), 'utf8'));
const route = (extra = {}) => ({
  method: 'GET',
  path: '/store/things',
  handler: 'listThings',
  policy: 'publishable',
  public_fields: 'public-fields.json',
  ...extra,
});
const manifestWith = (...routes) => ({ ...hello(), routes });
const refused = (manifest, fragment) => {
  const result = validateManifest(manifest);
  assert.equal(result.ok, false, 'should have been refused');
  assert.ok(
    result.errors.some((text) => text.includes(fragment)),
    `${fragment} not found in: ${result.errors.join('; ')}`,
  );
};

test('a publishable GET may declare cache with ttl and invalidated_by', () => {
  const result = validateManifest(
    manifestWith(
      route({
        cache: { ttl_seconds: 60, invalidated_by: ['catalog.changed', 'price.changed'] },
      }),
    ),
  );
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.deepEqual(result.manifest.routes[0].cache, {
    ttl_seconds: 60,
    invalidated_by: ['catalog.changed', 'price.changed'],
  });
});

test('cache is refused on a non-publishable route', () => {
  refused(
    manifestWith({
      method: 'GET',
      path: '/a',
      handler: 'a',
      policy: 'orders:read',
      cache: { ttl_seconds: 60, invalidated_by: ['catalog.changed'] },
    }),
    'publishable',
  );
});

test('cache is refused on a non-GET publishable route', () => {
  refused(
    manifestWith(
      route({
        method: 'POST',
        cache: { ttl_seconds: 60, invalidated_by: ['catalog.changed'] },
      }),
    ),
    'cache',
  );
});

test('cache is refused on an embed route', () => {
  refused(
    manifestWith(
      route({
        embed: true,
        cache: { ttl_seconds: 60, invalidated_by: ['catalog.changed'] },
      }),
    ),
    'cache',
  );
});

test('ttl_seconds must be an integer from 1 to 3600', () => {
  for (const bad of [0, -1, 1.5, 3601, '60']) {
    refused(manifestWith(route({ cache: { ttl_seconds: bad, invalidated_by: ['catalog.changed'] } })), '/cache');
  }
});

test('invalidated_by must be 1 to 10 event names', () => {
  refused(manifestWith(route({ cache: { ttl_seconds: 60, invalidated_by: [] } })), '/cache');
  refused(
    manifestWith(
      route({
        cache: {
          ttl_seconds: 60,
          invalidated_by: Array.from({ length: 11 }, (_, i) => `e.${i}`),
        },
      }),
    ),
    '/cache',
  );
});
