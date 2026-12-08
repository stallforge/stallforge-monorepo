import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { versionSource } from '../fixtures/child/versioned.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { childAvailable } from './helpers.mjs';

function serve(t) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const item = {
          url: req.url,
          auth: req.headers.authorization,
          secret: req.headers['x-secret'],
        };
        seen.push(item);
        if (req.url === '/redirect') {
          res.writeHead(302, { location: '/final' });
          res.end();
          return;
        }
        res.end(JSON.stringify({ ok: true, auth: item.auth, secret: item.secret }));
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

async function bootNet(t, capabilities = ['network:fetch', 'settings:read']) {
  const plugin = {
    name: 'netter',
    trust: 'unreviewed',
    manifest: {
      type: 'example',
      capabilities,
      network: { domains: ['127.0.0.1'] },
      settings: [{ key: 'api_secret', type: 'secret', label: 'API secret' }],
    },
    source: versionSource(1, { network: true }),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  assert.equal(
    (
      await h.call('PUT', '/api/plugins/unreviewed-setting', {
        token: admin.token,
        body: { enabled: true, confirm: true },
      })
    ).status,
    200,
  );
  assert.equal((await h.call('POST', '/api/plugins/netter/activate', { token: admin.token })).status, 412);
  assert.equal(
    (
      await h.call('POST', '/api/plugins/netter/approve', {
        token: admin.token,
        body: { capabilities, network_domains: ['127.0.0.1'] },
      })
    ).status,
    200,
  );
  assert.equal((await h.call('POST', '/api/plugins/netter/activate', { token: admin.token })).status, 200);
  return h;
}

test('brokered network: declared loopback works; undeclared domain is denied', { skip: !childAvailable }, async (t) => {
  const { base, seen } = await serve(t);
  const h = await bootNet(t);
  const core = h.kernel.loader.core;
  const secret = 'super-secret-value-xyz';
  await h.kernel.loader.host.setSecret('netter', 'api_secret', secret);

  const ok = await core.callHandler('netter', 'fetchIt', {
    url: `${base}/echo`,
    headers: { authorization: 'Bearer {{secret.api_secret}}' },
  });
  assert.equal(ok.status, 200);
  assert.ok(seen.some((item) => item.auth === `Bearer ${secret}`));
  const body = JSON.stringify(ok);
  assert.equal(body.includes(secret), false);
  assert.ok(String(ok.json?.auth ?? ok.body_text ?? '').includes('[redacted]') || !body.includes(secret));

  await assert.rejects(
    () => core.callHandler('netter', 'fetchIt', { url: 'https://example.invalid/' }),
    (error) => {
      assert.equal(error?.code, 'network_domain_denied');
      return true;
    },
  );

  const redirected = await core.callHandler('netter', 'fetchIt', { url: `${base}/redirect` });
  assert.equal(redirected.status, 302);
});
