import assert from 'node:assert/strict';
import test from 'node:test';
import { createEdge } from '../../src/admin-api/origin.edge.mjs';
import { SESSION_COOKIE } from '../../src/auth/cookies.mjs';
import { ConfigError, envName, loadConfig } from '../../src/config/index.mjs';
import { ADMIN_HEADERS, EXPOSE, evaluate } from '../../src/http/admin-origin.mjs';
import { adminSession, boot, variable } from '../kernel/helpers.mjs';

const ALLOWED = Object.freeze(['https://admin.example.test', 'http://localhost:5173']);

test('ADMIN_ORIGINS loads normalized https and loopback http origins', () => {
  const config = loadConfig({
    [envName('ADMIN_ORIGINS')]: 'https://admin.example.test,http://localhost:5173',
  });
  assert.deepEqual(config.adminOrigins, ['https://admin.example.test', 'http://localhost:5173']);
});

test('ADMIN_ORIGINS refuses path, ftp, non-loopback http, empty entries and more than 20', () => {
  const cases = [
    'https://a.test/path',
    'ftp://x',
    'http://evil.test',
    'https://a.test,,https://b.test',
    Array.from({ length: 21 }, (_, i) => `https://o${i}.test`).join(','),
  ];
  for (const value of cases) {
    try {
      loadConfig({ [envName('ADMIN_ORIGINS')]: value });
      assert.fail(`expected failure for ${value}`);
    } catch (error) {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.problems.some((problem) => problem.variable.includes('ADMIN_ORIGINS')));
    }
  }
});

test('evaluate: no Origin passes through', () => {
  assert.deepEqual(
    evaluate({
      method: 'GET',
      origin: undefined,
      requestOrigin: 'https://api.example.test',
      hasAuthorization: false,
      hasCookie: false,
      hasAdminHeader: false,
      allowed: ALLOWED,
    }),
    { kind: 'pass', headers: {} },
  );
});

test('evaluate: Origin null is unlisted', () => {
  const decision = evaluate({
    method: 'GET',
    origin: 'null',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: false,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(decision.kind, 'pass');
  assert.equal(decision.headers['access-control-allow-origin'], undefined);
});

test('evaluate: CR or LF in Origin is refused without echo', () => {
  const decision = evaluate({
    method: 'GET',
    origin: 'https://admin.example.test\r\nX-Injected: 1',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: false,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(decision.kind, 'refuse');
  assert.equal(JSON.stringify(decision.headers).includes('Injected'), false);
});

test('evaluate: listed origin preflight returns exact origin headers', () => {
  const decision = evaluate({
    method: 'OPTIONS',
    origin: 'https://admin.example.test',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: false,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(decision.kind, 'preflight');
  assert.equal(decision.headers['access-control-allow-origin'], 'https://admin.example.test');
  assert.equal(decision.headers['access-control-allow-credentials'], 'true');
  assert.equal(decision.headers['access-control-allow-headers'], ADMIN_HEADERS);
  assert.equal(decision.headers['access-control-expose-headers'], EXPOSE);
  assert.equal(decision.headers.vary, 'Origin');
  assert.notEqual(decision.headers['access-control-allow-origin'], '*');
});

test('evaluate: unlisted origin preflight is refused', () => {
  const decision = evaluate({
    method: 'OPTIONS',
    origin: 'https://evil.example.test',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: false,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(decision.kind, 'refuse');
});

test('evaluate: listed origin request gets credentialed CORS headers', () => {
  const decision = evaluate({
    method: 'GET',
    origin: 'http://localhost:5173',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: false,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(decision.kind, 'cors');
  assert.equal(decision.headers['access-control-allow-origin'], 'http://localhost:5173');
  assert.equal(decision.headers['access-control-allow-credentials'], 'true');
  assert.notEqual(decision.headers['access-control-allow-origin'], '*');
});

test('evaluate: cookie mutation from foreign origin needs x-admin-request', () => {
  const refused = evaluate({
    method: 'POST',
    origin: 'https://admin.example.test',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: true,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(refused.kind, 'refuse');

  const allowed = evaluate({
    method: 'POST',
    origin: 'https://admin.example.test',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: true,
    hasAdminHeader: true,
    allowed: ALLOWED,
  });
  assert.equal(allowed.kind, 'cors');
});

test('evaluate: bearer mutation skips the cookie CSRF check', () => {
  const decision = evaluate({
    method: 'POST',
    origin: 'https://admin.example.test',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: true,
    hasCookie: true,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(decision.kind, 'cors');
});

test('evaluate: unlisted origin gets no CORS headers on a GET', () => {
  const decision = evaluate({
    method: 'GET',
    origin: 'https://evil.example.test',
    requestOrigin: 'https://api.example.test',
    hasAuthorization: false,
    hasCookie: false,
    hasAdminHeader: false,
    allowed: ALLOWED,
  });
  assert.equal(decision.kind, 'pass');
  assert.equal(decision.headers['access-control-allow-origin'], undefined);
});

test('origin edge answers preflight and attaches CORS on listed origins', async () => {
  const edge = createEdge(() => ({
    config: { adminOrigins: [...ALLOWED], publicUrl: 'https://api.example.test' },
  }));
  const preflight = await edge(
    new Request('https://api.example.test/api/admin/session', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://admin.example.test',
        'access-control-request-method': 'GET',
      },
    }),
    {},
    async () => new Response('nope', { status: 500 }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://admin.example.test');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  assert.notEqual(preflight.headers.get('access-control-allow-origin'), '*');

  const next = await edge(
    new Request('https://api.example.test/api/admin/session', {
      method: 'GET',
      headers: { origin: 'https://admin.example.test' },
    }),
    {},
    async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );
  assert.equal(next.status, 200);
  assert.equal(next.headers.get('access-control-allow-origin'), 'https://admin.example.test');
  assert.notEqual(next.headers.get('access-control-allow-origin'), '*');
});

test('origin edge refuses unlisted preflight and cookie mutations without the admin header', async () => {
  const edge = createEdge(() => ({
    config: { adminOrigins: [...ALLOWED], publicUrl: 'https://api.example.test' },
  }));
  const badPreflight = await edge(
    new Request('https://api.example.test/api/roles', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example.test', 'access-control-request-method': 'POST' },
    }),
    {},
    async () => new Response('next', { status: 200 }),
  ).catch((error) => error);
  assert.equal(badPreflight.code, 'forbidden');
  assert.equal(badPreflight.headers?.['access-control-allow-origin'], undefined);

  const badPost = await edge(
    new Request('https://api.example.test/api/roles', {
      method: 'POST',
      headers: {
        origin: 'https://admin.example.test',
        cookie: `${SESSION_COOKIE}=token`,
      },
    }),
    {},
    async () => new Response('next', { status: 200 }),
  ).catch((error) => error);
  assert.equal(badPost.code, 'forbidden');
});

test('origin edge never overwrites an existing storefront CORS header', async () => {
  const edge = createEdge(() => ({
    config: { adminOrigins: [...ALLOWED], publicUrl: 'https://api.example.test' },
  }));
  const response = await edge(
    new Request('https://api.example.test/api/storefront', {
      method: 'GET',
      headers: { origin: 'https://admin.example.test' },
    }),
    {},
    async () =>
      new Response('ok', {
        status: 200,
        headers: { 'access-control-allow-origin': 'https://shop.example.test' },
      }),
  );
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://shop.example.test');
});

test('probe origin_allowed is true for a listed Origin under ADMIN_ORIGINS', async (t) => {
  const h = await boot(t, {
    env: { ...variable('ADMIN_ORIGINS', 'https://admin.example.test') },
  });
  await adminSession(h);
  const response = await h.call('GET', '/api/admin/probe', {
    headers: { origin: 'https://admin.example.test' },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.origin_allowed, true);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
});
