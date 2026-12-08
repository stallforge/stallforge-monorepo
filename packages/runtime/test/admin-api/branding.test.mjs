import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { adminSession, boot, entries } from '../kernel/helpers.mjs';

const good = { product_name: 'Shop admin', accent: '#245B8A', logo_url: null };

async function setup(t) {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const send = (method, route, body, as = token) =>
    h.call(method, route, {
      body,
      token: as,
      headers: method === 'GET' ? {} : { 'idempotency-key': randomUUID() },
    });
  const version = async () => (await (await send('GET', '/api/admin/branding')).json()).version;
  return { h, send, version };
}

test('the public read needs no session, answers three fields and is cacheable for 60 seconds', async (t) => {
  const { h } = await setup(t);
  const res = await h.call('GET', '/api/admin/branding/public');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
  assert.deepEqual(Object.keys(await res.json()).sort(), ['accent', 'logo_url', 'product_name']);
});

const REFUSALS = [
  ['accent format', { accent: 'red' }, 400],
  ['name with markup', { product_name: '<b>x</b>' }, 400],
  ['name too long', { product_name: 'x'.repeat(61) }, 400],
  ['logo script scheme', { logo_url: 'javascript:alert(1)' }, 400],
  ['logo data scheme', { logo_url: 'data:text/html,x' }, 400],
  ['logo path traversal', { logo_url: '/a/../b.png' }, 400],
  ['logo too long', { logo_url: `/${'a'.repeat(500)}` }, 400],
  ['low contrast', { accent: '#33AA22' }, 400],
];
for (const [name, patch, status] of REFUSALS) {
  test(`a write is refused: ${name}`, async (t) => {
    const { send, version } = await setup(t);
    const res = await send('PUT', '/api/admin/branding', { ...good, ...patch, version: await version() });
    assert.equal(res.status, status);
    assert.equal((await (await send('GET', '/api/admin/branding')).json()).product_name, 'Store admin');
  });
}

test('a low contrast refusal carries the check list', async (t) => {
  const { send, version } = await setup(t);
  const res = await send('PUT', '/api/admin/branding', { ...good, accent: '#33AA22', version: await version() });
  const body = await res.json();
  assert.ok(body.error.details.checks.some((c) => c.ok === false));
});

test('a stale version is refused with version_conflict and a write is audited', async (t) => {
  const { h, send, version } = await setup(t);
  const first = await version();
  assert.equal((await send('PUT', '/api/admin/branding', { ...good, version: first })).status, 200);
  const stale = await send('PUT', '/api/admin/branding', { ...good, product_name: 'Other', version: first });
  assert.equal(stale.status, 409);
  const audited = await entries(h.kernel.audit, 'setting.change');
  assert.ok(audited.some((e) => e.target === 'core/branding.accent'));
});

test('a write without the permission is refused', async (t) => {
  const { h, send, version } = await setup(t);
  const roleRes = await send('POST', '/api/roles', {
    name: `brand-ro-${randomUUID().slice(0, 8)}`,
    description: 'read branding',
    policies: ['setting:read'],
  });
  assert.equal(roleRes.status, 201);
  const role = await roleRes.json();
  const email = `brand-ro-${randomUUID().slice(0, 8)}@example.test`;
  const userRes = await send('POST', '/api/users', {
    email,
    display_name: 'Reader',
    role_ids: [role.id],
  });
  assert.equal(userRes.status, 201);
  const created = await userRes.json();
  const signed = await h.call('POST', '/api/auth/sign-in', {
    body: { email, password: created.one_time_password, mode: 'bearer' },
  });
  assert.equal(signed.status, 200);
  const readonly = { token: (await signed.json()).token };
  const res = await send('PUT', '/api/admin/branding', { ...good, version: await version() }, readonly.token);
  assert.equal(res.status, 403);
});

test('the generic settings route cannot store a failing accent', async (t) => {
  const { send } = await setup(t);
  const res = await send('PUT', '/api/settings/core/branding.accent', { value: '#33AA22' });
  assert.equal(res.status, 400);
});
