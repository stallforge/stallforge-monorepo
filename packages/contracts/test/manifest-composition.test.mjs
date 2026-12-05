import assert from 'node:assert/strict';
import test from 'node:test';
import { physicalTableName } from '../src/data-api/physical-name.mjs';
import { validateManifest } from '../src/manifest/validate.mjs';

function baseManifest(overrides = {}) {
  return {
    manifest_version: 0,
    name: 'composer',
    version: '0.1.0',
    license: 'Apache-2.0',
    type: 'example',
    sdk: '^0.4.0',
    entry: 'index.ts',
    capabilities: ['data:own', 'slots:call', 'plugins:call'],
    dependencies: [{ plugin: 'catalog', range: '^0.1.0' }],
    services: [{ name: 'quote', handler: 'quoteHandler' }],
    routes: [
      {
        method: 'POST',
        path: '/compose',
        handler: 'compose',
        policy: 'public',
        idempotency: 'required',
      },
    ],
    ...overrides,
  };
}

test('a valid manifest with services and both call capabilities passes', () => {
  const result = validateManifest(baseManifest());
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.ok(result.manifest.capabilities.includes('slots:call'));
  assert.ok(result.manifest.capabilities.includes('plugins:call'));
  assert.equal(result.manifest.services.length, 1);
  assert.equal(result.manifest.routes[0].idempotency, 'required');
});

test('an unknown key extends_tables is rejected', () => {
  const result = validateManifest({ ...baseManifest(), extends_tables: ['orders'] });
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes('extends_tables')),
    result.errors.join(' | '),
  );
});

test('plugins:call without dependencies is rejected', () => {
  const result = validateManifest(baseManifest({ dependencies: [] }));
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes('plugins:call') && error.includes('dependencies')),
    result.errors.join(' | '),
  );
});

test('duplicate service names are rejected', () => {
  const result = validateManifest(
    baseManifest({
      services: [
        { name: 'quote', handler: 'quoteA' },
        { name: 'quote', handler: 'quoteB' },
      ],
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes('/services') && error.includes('quote')),
    result.errors.join(' | '),
  );
});

test('route idempotency sometimes is rejected', () => {
  const result = validateManifest(
    baseManifest({
      routes: [
        {
          method: 'POST',
          path: '/compose',
          handler: 'compose',
          policy: 'public',
          idempotency: 'sometimes',
        },
      ],
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes('/routes/0/idempotency')),
    result.errors.join(' | '),
  );
});

test('two plugins declaring the same logical table get different physical names', () => {
  const a = physicalTableName('catalog', 'items');
  const b = physicalTableName('orders', 'items');
  assert.notEqual(a, b);
  assert.match(a, /^p_catalog__/);
  assert.match(b, /^p_orders__/);
});
