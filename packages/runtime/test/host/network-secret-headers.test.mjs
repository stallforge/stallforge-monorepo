// Where the host fills a secret placeholder: request header values only. The same text in a body or a URL goes out as
// plain text. A real loopback server sees exactly what left the host.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createSecrets } from '../../src/host/areas.mjs';
import { createNetworkArea } from '../../src/host/network.mjs';
import { hostParts, putSecret, SECRET } from './helpers.mjs';

const manifests = {
  alpha: { name: 'alpha', network: { domains: ['127.0.0.1'] }, settings: [{ key: 'api_key', type: 'secret' }] },
  unset: { name: 'unset', network: { domains: ['127.0.0.1'] }, settings: [{ key: 'api_key', type: 'secret' }] },
  dyn: {
    name: 'dyn',
    capabilities: ['network:fetch', 'network:fetch_dynamic'],
    settings: [{ key: 'api_key', type: 'secret' }],
  },
};
/** A loopback server that records the request line, the authorization header and the raw body of each call. */
function serve(t, answer = (seen) => `auth=${seen.auth}`) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const item = { url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') };
        seen.push(item);
        res.end(answer(item));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      t.after(
        () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(done);
          }),
      );
      resolve({ base: `http://127.0.0.1:${server.address().port}`, seen });
    });
  });
}
async function area(t, options = {}) {
  const { parts, manifestOf } = await hostParts(t, manifests);
  await putSecret(parts, 'alpha', 'api_key');
  await putSecret(parts, 'dyn', 'api_key');
  const secrets = createSecrets({ vault: parts.vault, store: parts.store, manifestOf });
  return createNetworkArea({ manifestOf, secrets, allowLoopback: true, ...options });
}

test('header placeholder is filled', async (t) => {
  const net = await area(t);
  const { base, seen } = await serve(t);
  await net.call('alpha', 'fetch', [`${base}/`, { headers: { Authorization: 'Bearer {{secret.api_key}}' } }]);
  assert.equal(seen[0].auth, `Bearer ${SECRET}`);
});

test('body placeholder is sent unchanged', async (t) => {
  const net = await area(t);
  const { base, seen } = await serve(t);
  const body = '{"k":"{{secret.api_key}}"}';
  await net.call('alpha', 'fetch', [`${base}/`, { method: 'POST', body }]);
  assert.equal(seen[0].body, body);
  assert.ok(!seen[0].body.includes(SECRET));
});

test('url placeholder is sent unchanged', async (t) => {
  const net = await area(t);
  const { base, seen } = await serve(t);
  await net.call('alpha', 'fetch', [`${base}/p/{{secret.api_key}}?k={{secret.api_key}}`]);
  assert.ok(!seen[0].url.includes(SECRET));
  assert.equal(decodeURIComponent(seen[0].url), '/p/{{secret.api_key}}?k={{secret.api_key}}');
});

test('header, body and url in one call: only the header carries the value', async (t) => {
  const net = await area(t);
  const { base, seen } = await serve(t);
  await net.call('alpha', 'fetch', [
    `${base}/x?k={{secret.api_key}}`,
    { method: 'POST', headers: { Authorization: 'Bearer {{secret.api_key}}' }, body: 'token={{secret.api_key}}' },
  ]);
  assert.equal(seen[0].auth, `Bearer ${SECRET}`);
  assert.equal(seen[0].body, 'token={{secret.api_key}}');
  assert.ok(!seen[0].url.includes(SECRET));
});

test('answer echoing the header is redacted', async (t) => {
  const net = await area(t);
  const { base } = await serve(t);
  const out = await net.call('alpha', 'fetch', [
    `${base}/`,
    { headers: { Authorization: 'Bearer {{secret.api_key}}' } },
  ]);
  assert.equal(out.body_text, 'auth=Bearer [redacted]');
});

test('header refusal paths keep their codes and never show the value', async (t) => {
  const net = await area(t);
  const { base, seen } = await serve(t);
  const errors = [];
  const capture = (fn) =>
    Promise.resolve()
      .then(fn)
      .then(
        () => null,
        (error) => {
          errors.push(error);
          return error.code;
        },
      );
  assert.equal(
    await capture(() => net.call('alpha', 'fetch', [`${base}/`, { headers: { A: '{{secret.nope}}' } }])),
    'unknown_setting',
  );
  assert.equal(
    await capture(() => net.call('unset', 'fetch', [`${base}/`, { headers: { A: '{{secret.api_key}}' } }])),
    'secret_not_set',
  );
  assert.equal(seen.length, 0);
  for (const error of errors) assert.ok(!JSON.stringify({ m: error.message, d: error.details }).includes(SECRET));
});

test('a dynamic call fills the header and sends the body placeholder unchanged', async (t) => {
  const sent = [];
  const net = await area(t, {
    allowLoopback: false,
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    pinned: async (request) => {
      sent.push(request);
      return { status: 200, headers: {}, bytes: Buffer.from('ok') };
    },
  });
  await net.call('dyn', 'fetch', [
    'https://hooks.example.test/in',
    { method: 'POST', headers: { Authorization: 'Bearer {{secret.api_key}}' }, body: '{"k":"{{secret.api_key}}"}' },
  ]);
  assert.equal(sent[0].headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(sent[0].body, '{"k":"{{secret.api_key}}"}');
});
