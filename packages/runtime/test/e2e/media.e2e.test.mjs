import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { UNSUPPORTED_REASON } from '../../src/media/upload.mjs';
import { bootCommerce, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

/** Minimal valid PNG (1×1) so the sniff accepts it. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
const TEXT_AS_PNG = Buffer.from('this is not an image, but the client calls it png');

const HOST_A = 'media-a.example';
const HOST_B = 'media-b.example';

function portOf(commerce) {
  return commerce.h.kernel.address.port;
}

function upload(commerce, bytes, { headers = {} } = {}) {
  return fetch(`http://127.0.0.1:${portOf(commerce)}/media/uploads`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${commerce.admin.token}`,
      'content-type': 'application/octet-stream',
      ...headers,
    },
    body: bytes,
  });
}

function embedGet(commerce, fileId, host) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: portOf(commerce),
        path: `/media/files/${fileId}`,
        method: 'GET',
        headers: { Host: host },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function errorBody(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

test('media: PNG upload, product image, embed serve, refusals and cross-store on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  const scope = commerce.scope();
  const now = new Date().toISOString();

  await commerce.h.kernel.store.run(
    'INSERT INTO store_hosts (host, for_tenant, for_store, created_at) VALUES (?, ?, ?, ?)',
    [HOST_A, scope.tenant, scope.store, now],
  );

  const otherStoreId = `store_${randomBytes(6).toString('hex')}`;
  await commerce.h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
    [otherStoreId, scope.tenant, 'Second media store', 'active', now],
  );
  await commerce.h.kernel.store.run(
    'INSERT INTO store_hosts (host, for_tenant, for_store, created_at) VALUES (?, ?, ?, ?)',
    [HOST_B, scope.tenant, otherStoreId, now],
  );

  const uploaded = await upload(commerce, PNG, { headers: { 'content-type': 'text/plain' } });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const file = await uploaded.json();
  assert.equal(file.content_type, 'image/png');
  assert.equal(file.size, PNG.length);
  assert.equal(typeof file.id, 'string');
  assert.equal(Object.keys(file).sort().join(','), 'content_type,id,size');

  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Media Widget',
      handle: `media-${randomBytes(3).toString('hex')}`,
      price_min_minor: '999',
      available: true,
      status: 'published',
      images: [file.id],
      variants: [{ sku: `MED-${randomBytes(3).toString('hex')}`, weight_grams: 100, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  assert.deepEqual(product.images, [file.id]);

  const served = await embedGet(commerce, file.id, HOST_A);
  assert.equal(served.status, 200);
  assert.equal(served.headers['content-type'], 'image/png');
  assert.equal(served.headers['content-length'], String(PNG.length));
  assert.equal(served.headers['cache-control'], 'public, max-age=3600');
  assert.equal(served.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(served.body, PNG);

  const foreign = await embedGet(commerce, file.id, HOST_B);
  assert.equal(foreign.status, 404);
  const missing = await embedGet(commerce, '00000000-0000-7000-8000-000000000000', HOST_A);
  assert.equal(missing.status, 404);

  for (const [label, bytes] of [
    ['svg', SVG],
    ['text-as-png', TEXT_AS_PNG],
  ]) {
    const refused = await upload(commerce, bytes, {
      headers: { 'content-type': 'image/png' },
    });
    assert.equal(refused.status, 400, label);
    const body = await errorBody(refused);
    assert.equal(body.error.code, 'bad_input', label);
    assert.equal(body.error.details.reason, UNSUPPORTED_REASON, label);
  }

  await commerce.h.kernel.store.transaction((tx) =>
    commerce.h.kernel.loader.settings.set(tx, {
      owner: 'core',
      key: 'media.max_bytes',
      value: 64,
      actor: { type: 'system' },
    }),
  );

  const uploadsRoot = path.join(commerce.dataDir, 'uploads', '.tmp');
  const before = fs.existsSync(uploadsRoot) ? fs.readdirSync(uploadsRoot) : [];
  const oversize = await upload(commerce, PNG);
  assert.equal(oversize.status, 413, await oversize.clone().text());
  const after = fs.existsSync(uploadsRoot) ? fs.readdirSync(uploadsRoot) : [];
  assert.deepEqual(after, before, 'oversize upload must not leave a temp file');
});
