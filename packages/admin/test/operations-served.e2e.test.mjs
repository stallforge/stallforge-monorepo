import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { adminSession, boot } from '../../runtime/test/kernel/helpers.mjs';
import { retryText } from '../src/pages/jobs/model.ts';

const json = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });

test('the doctor answer groups checks and carries no configuration secret', async (t) => {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const res = await h.call('GET', '/api/system/doctor?fresh=true', { token });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.groups) && body.groups.length > 0);
  for (const g of body.groups) {
    for (const c of g.checks) {
      assert.ok(['passed', 'warning', 'failed', 'not_checked'].includes(c.status));
    }
  }
  assert.equal(JSON.stringify(body).toLowerCase().includes('master_key'), false);
});

test('an audit write shows up in the list with the actor', async (t) => {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const created = await h.call('POST', '/api/roles', {
    token,
    headers: { 'idempotency-key': randomUUID() },
    body: { name: 'audit-probe', description: '', policies: ['setting:read'] },
  });
  assert.equal(created.status, 201);
  const list = await json(await h.call('GET', '/api/audit?limit=50', { token }));
  assert.equal(list.status, 200);
  const entry = (list.body.entries ?? []).find((e) => String(e.action).startsWith('role.'));
  assert.ok(entry, 'role creation is audited');
  assert.ok(entry.actor?.id);
});

test('retry text for a job that failed twice names attempt 2 of 3', async (t) => {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const listed = await json(await h.call('GET', '/api/jobs', { token }));
  assert.equal(listed.status, 200);
  assert.ok(Array.isArray(listed.body.jobs));

  const row = {
    status: 'retrying',
    attempts: 2,
    next_run_at: '2026-12-08T14:05:00.000Z',
  };
  const text = retryText(
    row,
    () => '14:05',
    (key, p) => {
      if (key === 'jobs.retry_state') return `Retry ${p.attempt} of ${p.max} at ${p.time}`;
      return key;
    },
  );
  assert.equal(text, 'Retry 2 of 3 at 14:05');

  // When the live host exposes a retrying job, the same shape must match.
  const live = (listed.body.jobs ?? []).find((j) => j.status === 'retrying' && j.attempts === 2);
  if (live) {
    assert.equal(
      retryText(
        live,
        () => '14:05',
        (key, p) => (key === 'jobs.retry_state' ? `Retry ${p.attempt} of ${p.max} at ${p.time}` : key),
      ),
      'Retry 2 of 3 at 14:05',
    );
  }
});
