import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HOST_COLUMNS, validateManifest } from '#contracts/src/manifest/validate.mjs';
import * as SdkRuntime from '#sdk';
import { dependencyStubs, requiredServices } from './stubs.ts';

const { METHODS, SDK_VERSION } = SdkRuntime as unknown as {
  METHODS: Record<string, string | null>;
  SDK_VERSION: string;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');
const sdkPkg = JSON.parse(fs.readFileSync(path.resolve(here, '../../../packages/plugin-sdk/package.json'), 'utf8')) as {
  version: string;
};

function readPluginManifest(name: string): {
  name: string;
  version: string;
  sdk?: string;
  services?: Array<{ name: string }>;
  tables?: Array<{ name: string; columns: Array<{ name: string }> }>;
  routes?: Array<{ policy?: string }>;
  settings?: Array<{ key: string }>;
} {
  return JSON.parse(fs.readFileSync(path.join(pluginsRoot, name, 'plugin.json'), 'utf8')) as ReturnType<
    typeof readPluginManifest
  >;
}

test('SDK METHODS include password and customer session methods', () => {
  for (const method of [
    'crypto.password_hash',
    'crypto.password_verify',
    'sessions.issue_customer',
    'sessions.revoke_customer',
  ]) {
    assert.ok(method in METHODS, `missing ${method}`);
  }
  assert.equal(sdkPkg.version, SDK_VERSION);
});

test('dependency manifests declare every service this plugin calls', () => {
  const needed = requiredServices();
  const customers = readPluginManifest('customers');
  const orders = readPluginManifest('orders');
  const cart = readPluginManifest('cart');
  const notifications = readPluginManifest('notification-templates');

  assert.ok(customers.version.localeCompare('0.2.0', undefined, { numeric: true }) >= 0);
  assert.ok(orders.version.localeCompare('0.2.0', undefined, { numeric: true }) >= 0);

  const names = (manifest: { services?: Array<{ name: string }> }) =>
    new Set((manifest.services ?? []).map((item) => item.name));

  for (const service of needed.customers) assert.ok(names(customers).has(service), `customers.${service}`);
  for (const service of needed.orders) assert.ok(names(orders).has(service), `orders.${service}`);
  for (const service of needed.cart) assert.ok(names(cart).has(service), `cart.${service}`);
  for (const service of needed.notifications) {
    assert.ok(names(notifications).has(service), `notification-templates.${service}`);
  }

  // Building stubs from the real manifests keeps the stub service list from drifting.
  const stubs = dependencyStubs();
  for (const dir of Object.values(stubs)) {
    assert.ok(fs.existsSync(path.join(dir, 'plugin.json')));
    assert.ok(fs.existsSync(path.join(dir, 'index.js')));
  }
});

test('event catalog holds deletion and erasure events with optional email_hash', () => {
  const catalog = JSON.parse(
    fs.readFileSync(path.resolve(here, '../../../packages/contracts/event-catalog.json'), 'utf8'),
  ) as {
    events: Array<{ name: string; payload_schema?: { properties?: Record<string, unknown>; required?: string[] } }>;
  };
  const byName = new Map(catalog.events.map((event) => [event.name, event]));

  for (const name of ['customer.deletion_requested', 'privacy.erasure_requested', 'privacy.erasure_completed']) {
    assert.ok(byName.has(name), `missing catalog event ${name}`);
  }

  for (const name of ['customer.deletion_requested', 'privacy.erasure_requested']) {
    const schema = byName.get(name)?.payload_schema;
    assert.ok(schema?.properties?.email_hash, `${name} must allow email_hash`);
    assert.equal((schema?.required ?? []).includes('email_hash'), false, `${name} email_hash is optional`);
  }
});

test('customer-accounts manifest validates and avoids reserved columns', () => {
  const raw = fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8');
  const manifest = JSON.parse(raw) as ReturnType<typeof readPluginManifest>;
  const result = validateManifest(manifest);
  assert.equal(result.ok, true, JSON.stringify(result));

  assert.equal(manifest.sdk, `^${SDK_VERSION}`);

  for (const table of manifest.tables ?? []) {
    for (const column of table.columns) {
      assert.equal(
        HOST_COLUMNS.includes(column.name as (typeof HOST_COLUMNS)[number]),
        false,
        `reserved column ${table.name}.${column.name}`,
      );
    }
  }

  for (const route of manifest.routes ?? []) {
    assert.match(
      String(route.policy ?? ''),
      /^(public|publishable|customer|[a-z][a-z0-9-]{0,40}:[a-z][a-z0-9_-]{0,40})$/,
    );
  }

  for (const setting of manifest.settings ?? []) {
    assert.match(setting.key, /^[a-z][a-z0-9_]{0,40}$/);
  }
});
