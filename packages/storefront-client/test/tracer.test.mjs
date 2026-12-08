import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { loadStorefrontSpec, responseSchemaFor } from '#contracts/src/openapi/load.mjs';
import { createStorefrontClient, StorefrontNetworkError } from '../src/index.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SPEC_PATH = path.resolve(ROOT, '../contracts/openapi/storefront.openapi.json');
const GENERATE = path.join(ROOT, 'tools/generate.mjs');

const FIXTURE = {
  items: [
    {
      id: 'prod_example_1',
      title: 'Example mug',
      handle: 'example-mug',
      description: 'A ceramic mug',
      images: ['file_example_1'],
      unit_system: 'metric',
      available: true,
      price: { currency: 'INR', min: '1299', max: '1499' },
      tags: [{ id: 'tag_example_1', handle: 'mugs', name: 'Mugs' }],
      options: [{ name: 'Size', values: ['S', 'M'] }],
      variants: [
        {
          id: 'var_example_1',
          sku: 'MUG-S',
          options: { Size: 'S' },
          requires_shipping: true,
          weight_display: { value: 350, unit: 'g' },
          dimensions_display: null,
          price: null,
        },
      ],
    },
  ],
  next_cursor: null,
};

async function withServer(handler, run) {
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((error) => {
      res.statusCode = 500;
      res.end(String(error));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}/`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test('the document loads with listProducts', () => {
  const spec = loadStorefrontSpec();
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.paths['/plugins/catalog/store/products'].get.operationId, 'listProducts');
});

test('generate --write then --check, and --check fails after a document edit', () => {
  const write = spawnSync(process.execPath, [GENERATE, '--write'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(write.status, 0, write.stderr || write.stdout);
  const check = spawnSync(process.execPath, [GENERATE, '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const original = fs.readFileSync(SPEC_PATH, 'utf8');
  try {
    const edited = original.replace('"version": "0.1.0"', '"version": "0.1.1"');
    assert.notEqual(edited, original);
    fs.writeFileSync(SPEC_PATH, edited);
    const stale = spawnSync(process.execPath, [GENERATE, '--check'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(stale.status, 1);
    assert.match(`${stale.stderr}${stale.stdout}`, /stale|missing/);
  } finally {
    fs.writeFileSync(SPEC_PATH, original);
    const restore = spawnSync(process.execPath, [GENERATE, '--write'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(restore.status, 0, restore.stderr || restore.stdout);
  }
});

test('listProducts tracer validates a 200 body and returns ok:false on 403', async () => {
  const schema = responseSchemaFor(loadStorefrontSpec(), 'listProducts', '200');
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  const validate = ajv.compile(schema);

  await withServer(
    async (req, res) => {
      assert.equal(req.headers['x-publishable-key'], 'pk_example_test_key');
      assert.equal(req.headers.origin, 'https://shop.example.test');
      const url = new URL(req.url, 'http://127.0.0.1');
      assert.equal(url.pathname, '/plugins/catalog/store/products');
      assert.equal(url.searchParams.get('limit'), '2');
      if (req.headers['x-publishable-key'] === 'deny') {
        res.statusCode = 403;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { code: 'forbidden', message: 'denied' } }));
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(FIXTURE));
    },
    async (baseUrl) => {
      const client = createStorefrontClient({
        baseUrl,
        publishableKey: 'pk_example_test_key',
        origin: 'https://shop.example.test',
      });
      const ok = await client.listProducts({ limit: 2 });
      assert.equal(ok.ok, true);
      assert.equal(ok.status, 200);
      assert.equal(validate(ok.body), true, JSON.stringify(validate.errors));
    },
  );

  await withServer(
    async (_req, res) => {
      res.statusCode = 403;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: { code: 'forbidden', message: 'denied' } }));
    },
    async (baseUrl) => {
      const client = createStorefrontClient({
        baseUrl,
        publishableKey: 'pk_example_test_key',
        origin: 'https://shop.example.test',
      });
      const denied = await client.listProducts({ limit: 2 });
      assert.equal(denied.ok, false);
      assert.equal(denied.status, 403);
      assert.equal(denied.error.code, 'forbidden');
    },
  );
});

test('createStorefrontClient refuses ftp and user info', () => {
  assert.throws(() => createStorefrontClient({ baseUrl: 'ftp://x', publishableKey: 'k' }), TypeError);
  assert.throws(
    () => createStorefrontClient({ baseUrl: 'https://user:pass@shop.example.test', publishableKey: 'k' }),
    TypeError,
  );
});

test('StorefrontNetworkError is thrown on transport failure', async () => {
  const client = createStorefrontClient({
    baseUrl: 'http://127.0.0.1:9/',
    publishableKey: 'pk_example_test_key',
    fetch: async () => {
      throw new Error('boom');
    },
  });
  await assert.rejects(
    () => client.listProducts({}),
    (error) => {
      assert.equal(error instanceof StorefrontNetworkError, true);
      return true;
    },
  );
});
