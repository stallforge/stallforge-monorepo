import assert from 'node:assert/strict';
import test from 'node:test';
import { formatReport, runDoctor } from '../../src/ops/doctor.mjs';
import { freshTarget, skipPg } from '../cutover/helpers.mjs';
import { variable } from '../kernel/helpers.mjs';
import { adminSession, bootWithDatabase } from '../setup/helpers.mjs';
import { pgEnv } from '../support/pg-env.mjs';

const ids = ['database-reachable', 'database-version', 'database-roles', 'database-generation', 'database-pin'];

test('doctor reports the five postgres checks as not applicable on SQLite', async () => {
  const report = await runDoctor({
    env: {
      ...variable('MASTER_KEY', `k1:${Buffer.alloc(32).toString('base64')}`),
      ...variable('DATA_DIR', '/tmp/doctor-sqlite-missing-no-store'),
    },
  });
  const text = formatReport(report);
  for (const id of ids) {
    const row = report.checks.find((item) => item.id === id);
    assert.ok(row, id);
    assert.match(row.message, /not applicable/i);
  }
  assert.equal(report.exitCode, 0);
  assert.doesNotMatch(text, /postgres:\/\//i);
});

test('doctor postgres checks pass on a commerce instance', { skip: skipPg, timeout: 180000 }, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const admin = await adminSession(h);
  const activate = await h.call('POST', '/api/plugins/database-postgres/activate', { token: admin.token });
  assert.ok([200, 409].includes(activate.status), `activate ${activate.status}`);
  const target = await freshTarget(t);
  const body = {
    owner_url: target.connection.owner_url,
    runtime_url: target.connection.runtime_url,
    tls_mode: 'plain-local',
  };
  assert.equal((await h.call('POST', '/api/setup/database/migrate', { token: admin.token, body })).status, 202);
  let final = null;
  for (let i = 0; i < 400; i += 1) {
    final = await (await h.call('GET', '/api/setup/database/status', { token: admin.token })).json();
    if (final.state === 'done' || final.state === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(final?.state, 'done', JSON.stringify(final));
  // Stop before doctor + DROP so cutover owner pools are closed (store.close → closeAll).
  await h.stop();

  const report = await runDoctor({
    env: {
      ...variable('MASTER_KEY', h.masterKey),
      ...variable('DATA_DIR', h.dir),
    },
    imageDir: h.imageDir,
  });
  const text = formatReport(report);
  for (const id of ids) {
    const row = report.checks.find((item) => item.id === id);
    assert.ok(row, id);
    assert.equal(row.status, 'ok', `${id}: ${row.message}`);
  }
  assert.match(text, /PostgreSQL major \d+/);
  assert.doesNotMatch(text, /postgres:\/\//i);
  assert.doesNotMatch(text, /@127\.0\.0\.1/);
});
