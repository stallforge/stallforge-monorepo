import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareCredential } from '../../src/auth/identities.mjs';
import { adminSession, boot, entries, newPassword } from '../kernel/helpers.mjs';

test('maintenance mode persists, refuses writes, keeps sign-in and the toggle reachable', async (t) => {
  const h = await boot(t);
  const admin = await adminSession(h);

  const on = await h.call('POST', '/api/system/maintenance', { token: admin.token, body: { enabled: true } });
  assert.equal(on.status, 200);
  assert.equal((await on.json()).enabled, true);

  const refused = await h.call('POST', '/api/plugins/nobody/reactivate', { token: admin.token });
  assert.equal(refused.status, 503);
  assert.equal((await refused.json()).error.details.reason, 'maintenance');
  assert.equal((await h.call('GET', '/health/live')).status, 200);

  const signedIn = await h.call('POST', '/api/auth/sign-in', {
    body: { email: admin.email, password: admin.password, mode: 'bearer' },
  });
  assert.equal(signedIn.status, 200);

  const staffPassword = newPassword();
  const credential = await prepareCredential(staffPassword);
  await h.kernel.store.transaction((tx) =>
    h.kernel.auth.identities.create(tx, {
      email: 'staff@example.test',
      displayName: 'Staff',
      actorType: 'staff',
      credential,
      actor: { type: 'system' },
    }),
  );
  const staffSign = await h.call('POST', '/api/auth/sign-in', {
    body: { email: 'staff@example.test', password: staffPassword, mode: 'bearer' },
  });
  assert.equal(staffSign.status, 200);
  const staffToken = (await staffSign.json()).token;
  assert.equal(
    (await h.call('POST', '/api/system/maintenance', { token: staffToken, body: { enabled: false } })).status,
    403,
  );

  const ready = await (await h.call('GET', '/health/ready', { token: admin.token })).json();
  const gateCheck = ready.checks.find((c) => c.name === 'write-gate');
  assert.equal(gateCheck.ok, true);
  assert.equal(gateCheck.detail.writes, 'refused');

  const listed = h.kernel.layer
    .routes()
    .some((route) => route.path === '/api/system/maintenance' && route.policy?.permission === 'system:maintenance');
  assert.equal(listed, true);

  const changed = (await entries(h.kernel.audit, 'setting.change')).filter(
    (row) => row.target === 'core/maintenance.enabled',
  );
  assert.ok(changed.length >= 1);

  assert.equal(
    (await h.call('POST', '/api/system/maintenance', { token: admin.token, body: { enabled: false } })).status,
    200,
  );
  assert.equal((await h.call('POST', '/api/plugins/nobody/reactivate', { token: admin.token })).status, 404);

  await h.call('POST', '/api/system/maintenance', { token: admin.token, body: { enabled: true } });
  await h.stop();

  const again = await boot(t, { dir: h.dir });
  assert.equal(again.kernel.gate.isHeld(), true);
  assert.equal(again.kernel.maintenance.status().enabled, true);
  const againAdmin = await again.call('POST', '/api/auth/sign-in', {
    body: { email: admin.email, password: admin.password, mode: 'bearer' },
  });
  assert.equal(againAdmin.status, 200);
  const token = (await againAdmin.json()).token;
  assert.equal((await again.call('POST', '/api/plugins/nobody/reactivate', { token })).status, 503);
});
