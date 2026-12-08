import assert from 'node:assert/strict';
import test from 'node:test';
import { adminSession, boot } from '../../runtime/test/kernel/helpers.mjs'; // VERIFY: boundary scan

test('the sign-in screen can read branding without a session, a write changes it and low contrast is refused', async (t) => {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const read = await h.call('GET', '/api/admin/branding/public');
  assert.deepEqual(await read.json(), { product_name: 'Store admin', accent: '#245B8A', logo_url: null });

  const staff = await (await h.call('GET', '/api/admin/branding', { token })).json();
  const put = (body) =>
    h.call('PUT', '/api/admin/branding', { token, body, headers: { 'idempotency-key': crypto.randomUUID() } });
  const saved = await put({
    version: staff.version,
    product_name: 'Shop admin',
    accent: '#1F5280',
    logo_url: '/media/logo.png',
  });
  assert.equal(saved.status, 200);

  const after = await (await h.call('GET', '/api/admin/branding/public')).json();
  assert.deepEqual(after, { product_name: 'Shop admin', accent: '#1F5280', logo_url: '/media/logo.png' });

  const failing = await put({ ...(await saved.json()), accent: '#33AA22' });
  assert.equal(failing.status, 400);
  assert.equal((await (await h.call('GET', '/api/admin/branding/public')).json()).accent, '#1F5280');
});
