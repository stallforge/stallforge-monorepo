import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPublicFieldFiles, validateManifest } from '../src/manifest/validate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hello = () => JSON.parse(fs.readFileSync(path.join(root, 'fixtures/plugins/hello/plugin.json'), 'utf8'));
const manifestWith = (...routes) => ({ ...hello(), routes });
const customerRoute = (extra = {}) => ({
  method: 'GET',
  path: '/me',
  handler: 'me',
  policy: 'customer',
  public_fields: 'public-fields.json',
  ...extra,
});
const publishableRoute = (extra = {}) => ({
  method: 'GET',
  path: '/items',
  handler: 'listItems',
  policy: 'publishable',
  public_fields: 'public-fields.json',
  ...extra,
});

function expectRule(manifest, rule) {
  const result = validateManifest(manifest);
  assert.equal(result.ok, false, `expected rule ${rule} to fail`);
  assert.ok(
    result.details.some((d) => d.rule === rule),
    `expected rule ${rule} in ${JSON.stringify(result.details)}`,
  );
}

test('customer policy validates only with public_fields and accepts rate_limit and credentials', () => {
  const valid = validateManifest(manifestWith(customerRoute({ rate_limit: 60, credentials: true })));
  assert.equal(valid.ok, true, valid.errors.join('; '));
  assert.equal(valid.manifest.routes[0].policy, 'customer');

  const { public_fields: _omit, ...noFields } = customerRoute();
  expectRule(manifestWith(noFields), 'required');
  expectRule(manifestWith(customerRoute({ embed: true })), 'customer_no_embed');
  expectRule(
    manifestWith(customerRoute({ cache: { ttl_seconds: 60, invalidated_by: ['catalog.updated'] } })),
    'customer_no_cache',
  );
});

test('customer policy checks allow-list files and is rejected on screens', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-customer-'));
  try {
    const missing = validateManifest(manifestWith(customerRoute({ public_fields: 'missing.json' })));
    assert.equal(missing.ok, true);
    assert.equal(checkPublicFieldFiles(missing.manifest, dir).length, 1);

    fs.writeFileSync(path.join(dir, 'public-fields.json'), '{"allow":["id"]}');
    const ok = validateManifest(manifestWith(customerRoute()));
    assert.deepEqual(checkPublicFieldFiles(ok.manifest, dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const screen = {
    ...hello(),
    screens: [{ id: 's1', attach_to: 'orders.list', file: 'one.js', permission: 'customer' }],
  };
  assert.equal(validateManifest(screen).ok, false);
});

test('credentials flag validates on publishable without cache and fails on cache or non-publishable', () => {
  const pub = validateManifest(
    manifestWith(publishableRoute({ method: 'POST', path: '/sessions', handler: 'signIn', credentials: true })),
  );
  assert.equal(pub.ok, true, pub.errors.join('; '));

  expectRule(
    manifestWith(
      publishableRoute({
        credentials: true,
        cache: { ttl_seconds: 60, invalidated_by: ['catalog.updated'] },
      }),
    ),
    'credentials_no_cache',
  );

  for (const policy of ['public', 'orders:read']) {
    expectRule(
      manifestWith({ method: 'POST', path: '/x', handler: 'x', policy, credentials: true }),
      'publishable_only',
    );
  }
});

test('idempotency none validates on mutating routes', () => {
  const result = validateManifest(
    manifestWith(
      publishableRoute({
        method: 'POST',
        path: '/sessions',
        handler: 'signIn',
        credentials: true,
        idempotency: 'none',
      }),
    ),
  );
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.equal(result.manifest.routes[0].idempotency, 'none');
});
