import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadStorefrontSpec } from '../../contracts/src/openapi/load.mjs';
import { loadPublicFields } from '../../runtime/src/http/public-fields.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const PLUGINS = path.join(ROOT, 'plugins');

/** Account routes stay pending until every customer operation is documented. Empty when done. */
const PENDING = new Set();

const EXPECTED_IDS = [
  'listProducts',
  'getProduct',
  'getProductByHandle',
  'searchProducts',
  'listCategories',
  'listCollections',
  'getCollectionByHandle',
  'listRegions',
  'createCart',
  'getCart',
  'setCartLine',
  'removeCartLine',
  'setCartAddresses',
  'setCartShippingOption',
  'listShippingOptions',
  'applyPromotion',
  'removePromotion',
  'getCheckoutPolicy',
  'startCheckout',
  'completeCheckout',
  'checkout',
  'lookupOrder',
  'registerCustomer',
  'signIn',
  'requestPasswordReset',
  'resetPassword',
  'verifyEmail',
  'requestEmailVerification',
  'signOut',
  'getMe',
  'updateMe',
  'listAddresses',
  'createAddress',
  'updateAddress',
  'deleteAddress',
  'listMyOrders',
  'getMyOrder',
  'claimGuestOrders',
  'requestDeletion',
  'exportMyData',
  'getPaymentOrigins',
];

const CART_TOKEN_OPS = new Set([
  'getCart',
  'setCartLine',
  'removeCartLine',
  'setCartAddresses',
  'setCartShippingOption',
  'listShippingOptions',
  'applyPromotion',
  'removePromotion',
]);

function toOpenApiPath(pluginPath) {
  return pluginPath.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
}

function loadManifestRoutes() {
  const routes = [];
  for (const name of fs.readdirSync(PLUGINS).sort()) {
    const manifestPath = path.join(PLUGINS, name, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const route of manifest.routes ?? []) {
      if (route.policy !== 'publishable' && route.policy !== 'customer') continue;
      routes.push({
        plugin: name,
        method: String(route.method).toUpperCase(),
        path: route.path,
        mounted: toOpenApiPath(`/plugins/${name}${route.path}`),
        handler: route.handler,
        policy: route.policy,
        public_fields: route.public_fields ?? null,
        idempotency: route.idempotency ?? null,
        key: `${name}:${route.handler}`,
      });
    }
  }
  routes.push({
    plugin: 'core',
    method: 'GET',
    path: '/store/payment-origins',
    mounted: '/store/payment-origins',
    handler: 'paymentOrigins',
    policy: 'publishable',
    public_fields: null,
    idempotency: null,
    key: 'core:paymentOrigins',
  });
  return routes;
}

function operationsOf(doc) {
  const out = [];
  for (const [apiPath, methods] of Object.entries(doc.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods ?? {})) {
      if (method.startsWith('x-') || method === 'parameters') continue;
      out.push({ apiPath, method: method.toUpperCase(), operation });
    }
  }
  return out;
}

function resolveParam(doc, param) {
  if (param?.$ref) {
    const name = param.$ref.split('/').at(-1);
    return doc.components?.parameters?.[name];
  }
  return param;
}

function schemaOf(doc, schema) {
  if (!schema) return null;
  if (schema.$ref) {
    const name = schema.$ref.split('/').at(-1);
    return doc.components?.schemas?.[name] ?? null;
  }
  return schema;
}

function sampleFrom(doc, schema, seen = new Set()) {
  const resolved = schemaOf(doc, schema);
  if (!resolved) return null;
  if (schema?.$ref) {
    if (seen.has(schema.$ref)) return {};
    seen = new Set([...seen, schema.$ref]);
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (Array.isArray(resolved[key]) && resolved[key].length > 0) {
      return sampleFrom(doc, resolved[key][0], seen);
    }
  }
  if (Array.isArray(resolved.allOf) && resolved.allOf.length > 0) {
    return Object.assign({}, ...resolved.allOf.map((branch) => sampleFrom(doc, branch, seen) ?? {}));
  }
  const types = [resolved.type].flat().filter(Boolean);
  if (types.includes('null') && types.length === 1) return null;
  if (types.includes('array')) return [sampleFrom(doc, resolved.items ?? { type: 'string' }, seen)];
  if (types.includes('object') || resolved.properties) {
    const out = {};
    for (const [name, child] of Object.entries(resolved.properties ?? {})) {
      out[name] = sampleFrom(doc, child, seen);
    }
    return out;
  }
  if (types.includes('boolean')) return true;
  if (types.includes('integer') || types.includes('number')) return resolved.minimum ?? 1;
  if (resolved.enum) return resolved.enum[0];
  return 'example';
}

function assertAllowList(doc, operation, allowFile) {
  if (!allowFile) return;
  const apply = loadPublicFields(allowFile);
  for (const [status, response] of Object.entries(operation.responses ?? {})) {
    if (!status.startsWith('2') && status !== '301') continue;
    const schema = response.content?.['application/json']?.schema;
    if (!schema) continue;
    const sample = sampleFrom(doc, schema);
    if (sample === null || typeof sample !== 'object') continue;
    const cut = apply(sample);
    assert.deepEqual(cut, sample, `${operation.operationId} ${status} documents a field the allow-list would strip`);
  }
}

test('storefront OpenAPI matches publishable and customer routes', () => {
  const doc = loadStorefrontSpec();
  const manifests = loadManifestRoutes();
  const ops = operationsOf(doc);
  const excluded = Array.isArray(doc['x-excluded']) ? doc['x-excluded'] : [];
  const excludedKeys = new Set();

  for (const entry of excluded) {
    assert.ok(entry && typeof entry === 'object', 'x-excluded entry must be an object');
    assert.ok(typeof entry.plugin === 'string' && entry.plugin, 'x-excluded needs plugin');
    assert.ok(typeof entry.handler === 'string' && entry.handler, 'x-excluded needs handler');
    assert.ok(typeof entry.reason === 'string' && entry.reason.trim() !== '', 'x-excluded needs reason');
    const key = `${entry.plugin}:${entry.handler}`;
    const match = manifests.find((route) => route.key === key);
    assert.ok(match, `stale x-excluded ${key}`);
    excludedKeys.add(key);
  }

  const byMount = new Map();
  for (const op of ops) {
    byMount.set(`${op.method} ${op.apiPath}`, op);
  }

  const documentedIds = [];
  for (const op of ops) {
    documentedIds.push(op.operation.operationId);
    const routeMeta = op.operation['x-route'];
    assert.ok(routeMeta?.plugin && routeMeta?.handler, `${op.operation.operationId} needs x-route`);
    const key = `${routeMeta.plugin}:${routeMeta.handler}`;
    const manifest = manifests.find((route) => route.key === key);
    assert.ok(manifest, `${op.operation.operationId} has no matching manifest route`);
    assert.equal(op.method, manifest.method, `${op.operation.operationId} method`);
    assert.equal(op.apiPath, manifest.mounted, `${op.operation.operationId} path`);
    assert.equal(excludedKeys.has(key), false, `${key} is both documented and excluded`);

    const security = op.operation.security ?? [];
    assert.ok(security.length >= 1, `${op.operation.operationId} security`);
    const requirement = security[0];
    assert.ok('publishableKey' in requirement, `${op.operation.operationId} publishableKey`);
    if (manifest.policy === 'customer') {
      assert.ok('customerSession' in requirement, `${op.operation.operationId} customerSession`);
      assert.equal(Object.keys(requirement).sort().join(','), 'customerSession,publishableKey');
    } else {
      assert.equal('customerSession' in requirement, false, `${op.operation.operationId} must not require session`);
    }

    const params = (op.operation.parameters ?? []).map((param) => resolveParam(doc, param)).filter(Boolean);
    if (manifest.idempotency === 'required') {
      const idem = params.find((param) => param.name === 'Idempotency-Key');
      assert.ok(idem?.required === true, `${op.operation.operationId} Idempotency-Key required`);
    }
    if (CART_TOKEN_OPS.has(op.operation.operationId)) {
      const cart = params.find((param) => param.name === 'X-Cart-Token');
      assert.ok(cart?.required === true, `${op.operation.operationId} X-Cart-Token required`);
    }

    assert.ok(op.operation.responses?.['403'], `${op.operation.operationId} documents 403`);

    if (manifest.public_fields) {
      const allowFile = path.join(PLUGINS, manifest.plugin, manifest.public_fields);
      assertAllowList(doc, op.operation, allowFile);
    }
  }

  for (const route of manifests) {
    if (PENDING.has(route.key)) continue;
    if (excludedKeys.has(route.key)) continue;
    const found = ops.find(
      (op) => op.operation['x-route']?.plugin === route.plugin && op.operation['x-route']?.handler === route.handler,
    );
    assert.ok(found, `missing document for ${route.method} ${route.mounted} (${route.key})`);
  }

  for (const pending of PENDING) {
    assert.ok(
      manifests.some((route) => route.key === pending),
      `PENDING entry ${pending} is not a real route`,
    );
  }

  const unique = new Set(documentedIds);
  assert.equal(unique.size, documentedIds.length, 'operationIds must be unique');
  for (const id of documentedIds) {
    assert.ok(EXPECTED_IDS.includes(id), `unexpected operationId ${id}`);
  }
  if (PENDING.size === 0) {
    assert.equal(documentedIds.length, EXPECTED_IDS.length);
    assert.deepEqual([...documentedIds].sort(), [...EXPECTED_IDS].sort());
  } else {
    assert.ok(documentedIds.length >= 23, `expected at least 23 non-account operations, got ${documentedIds.length}`);
  }
});
