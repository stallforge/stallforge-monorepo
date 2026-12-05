import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createAuthService } from '../../src/auth/service.mjs';
import { createLogger } from '../../src/log/index.mjs';
import { createRbac } from '../../src/rbac/index.mjs';
import { createSetup } from '../../src/setup/setup.mjs';
import { createStageState, hasActiveSuperuser } from '../../src/setup/stage.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';

const password = () => `pw-${randomBytes(12).toString('hex')}`;
const count = async (store, table) => Number((await store.get(`SELECT COUNT(*) AS n FROM ${table}`)).n);
const entries = async (audit, action) => {
  const found = await audit.list({ action });
  return Array.isArray(found) ? found : found.entries;
};

async function world(t, { wrapAudit = (audit) => audit, setup = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  const base = createAudit({ store });
  const audit = wrapAudit(base);
  const rbac = createRbac({ store, audit });
  await rbac.tx((tx) => rbac.seedCore(tx));
  const auth = createAuthService({
    store,
    audit,
    beforeDisable: rbac.assertIdentityNotLastSuperuser,
    afterCreate: (tx, identity) =>
      rbac.actors.create(tx, { type: identity.actorType, id: identity.id, displayName: identity.displayName }),
  });
  const stage = createStageState({ store });
  await stage.refresh();
  const lines = [];
  const logger = createLogger({ write: (line) => lines.push(JSON.parse(line)) });
  const service = createSetup({ store, audit, auth, rbac, stage, logger, ...setup });
  t.after(async () => {
    await rbac.close();
    await base.close();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const printed = () => lines.filter((line) => line.msg === 'setup_required').map((line) => line.setup_token);
  return { store, audit, rbac, auth, stage, setup: service, lines, printed };
}

test('tracer: the token creates the first superuser in one step, who can then sign in, and setup closes', async (t) => {
  const w = await world(t);
  const { announce } = await w.setup.prepare();
  assert.equal(announce('http://localhost:3000/setup'), true);
  assert.equal(w.printed().length, 1);
  const [token] = w.printed();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const stored = await w.store.all('SELECT * FROM setup_token');
  assert.equal(stored.length, 1);
  assert.match(stored[0].token_hash, /^sha256:[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(stored).includes(token));
  const pw = password();
  const identity = await w.setup.complete({
    token,
    email: 'Owner@example.test',
    password: pw,
    displayName: 'Owner',
    ip: '203.0.113.9',
  });
  assert.equal(identity.actorType, 'staff');
  assert.equal(await count(w.store, 'setup_token'), 0);
  assert.equal(w.stage.current(), 'system');
  assert.equal((await w.store.get('SELECT stage FROM instance_stage WHERE id = ?', ['instance'])).stage, 'system');
  assert.equal(await hasActiveSuperuser(w.store), true);
  assert.equal((await entries(w.audit, 'setup.complete')).length, 1);
  assert.equal(await w.rbac.authorize({ id: identity.id, type: 'staff' }, 'role:write', {}), true);
  const session = await w.auth.signIn({ email: 'owner@example.test', password: pw });
  assert.equal(session.identity.id, identity.id);
  const others = JSON.stringify(w.lines.filter((line) => line.msg !== 'setup_required'));
  assert.ok(!others.includes(token) && !others.includes(pw));
});

test('after setup every attempt answers not_found, with or without the old token', async (t) => {
  const w = await world(t);
  const { announce } = await w.setup.prepare();
  announce('u');
  const [token] = w.printed();
  await w.setup.complete({ token, email: 'owner@example.test', password: password(), displayName: 'Owner', ip: 'a' });
  const again = (value) =>
    w.setup.complete({
      token: value,
      email: 'other@example.test',
      password: password(),
      displayName: 'Other',
      ip: 'b',
    });
  await assert.rejects(again(token), (error) => error.code === 'not_found');
  await assert.rejects(again('x'.repeat(43)), (error) => error.code === 'not_found');
  assert.equal(await count(w.store, 'identities'), 1);
  const after = await w.setup.prepare();
  assert.equal(after.announce('u'), false);
  assert.equal(w.printed().length, 1);
});

test('wrong tokens are refused, audited and rate limited per client; another client is unaffected', async (t) => {
  const w = await world(t, { setup: { attempts: { max: 3, windowMs: 60_000 } } });
  const { announce } = await w.setup.prepare();
  announce('u');
  const attempt = (token, ip) =>
    w.setup.complete({ token, email: 'owner@example.test', password: password(), displayName: 'Owner', ip });
  for (let i = 0; i < 3; i += 1)
    await assert.rejects(attempt('x'.repeat(43), '198.51.100.1'), (error) => error.code === 'forbidden');
  await assert.rejects(attempt(w.printed()[0], '198.51.100.1'), (error) => error.code === 'rate_limited');
  await assert.rejects(attempt('y'.repeat(43), '198.51.100.1'), (error) => error.code === 'rate_limited');
  assert.equal((await entries(w.audit, 'setup.token_rejected')).length, 3);
  assert.equal((await entries(w.audit, 'setup.rate_limited')).length, 1);
  assert.equal(await count(w.store, 'identities'), 0);
  const identity = await attempt(w.printed()[0], '198.51.100.2');
  assert.equal(identity.actorType, 'staff');
});

test('a failure at the last step leaves nothing behind and the token still works', async (t) => {
  let fail = true;
  const w = await world(t, {
    wrapAudit: (base) => ({
      ...base,
      record: (tx, entry) =>
        fail && entry.action === 'setup.complete'
          ? Promise.reject(new Error('injected failure'))
          : base.record(tx, entry),
    }),
  });
  const { announce } = await w.setup.prepare();
  announce('u');
  const [token] = w.printed();
  const input = { token, email: 'owner@example.test', password: password(), displayName: 'Owner', ip: 'a' };
  await assert.rejects(w.setup.complete(input), /injected failure/);
  for (const table of ['identities', 'actors', 'assignments']) assert.equal(await count(w.store, table), 0, table);
  assert.equal(await count(w.store, 'setup_token'), 1);
  assert.equal(w.stage.current(), 'setup');
  assert.equal(await hasActiveSuperuser(w.store), false);
  fail = false;
  const identity = await w.setup.complete(input);
  assert.equal(await hasActiveSuperuser(w.store), true);
  assert.equal(identity.actorType, 'staff');
});

test('two parallel requests with the valid token leave exactly one administrator', async (t) => {
  const w = await world(t);
  const { announce } = await w.setup.prepare();
  announce('u');
  const [token] = w.printed();
  const attempt = (email) => w.setup.complete({ token, email, password: password(), displayName: email, ip: email });
  const results = await Promise.allSettled([attempt('a@example.test'), attempt('b@example.test')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const failed = results.find((r) => r.status === 'rejected');
  assert.equal(failed.reason.code, 'not_found');
  assert.equal(await count(w.store, 'identities'), 1);
  assert.equal(await count(w.store, 'assignments'), 1);
});

test('a password that breaks the policy is a bad_input and consumes nothing', async (t) => {
  const w = await world(t);
  const { announce } = await w.setup.prepare();
  announce('u');
  const [token] = w.printed();
  await assert.rejects(
    w.setup.complete({ token, email: 'owner@example.test', password: 'short', displayName: 'Owner', ip: 'a' }),
    (error) => error.code === 'bad_input',
  );
  assert.equal(await count(w.store, 'identities'), 0);
  assert.equal(await count(w.store, 'setup_token'), 1);
  const identity = await w.setup.complete({
    token,
    email: 'owner@example.test',
    password: password(),
    displayName: 'Owner',
    ip: 'a',
  });
  assert.equal(identity.actorType, 'staff');
});

test('each start while no superuser exists replaces the token', async (t) => {
  const w = await world(t);
  (await w.setup.prepare()).announce('u');
  (await w.setup.prepare()).announce('u');
  const [first, second] = w.printed();
  assert.notEqual(first, second);
  assert.equal(await count(w.store, 'setup_token'), 1);
  const attempt = (token) =>
    w.setup.complete({ token, email: 'owner@example.test', password: password(), displayName: 'Owner', ip: 'a' });
  await assert.rejects(attempt(first), (error) => error.code === 'forbidden');
  assert.equal((await attempt(second)).actorType, 'staff');
});

test('headless: both variables create the administrator once, later starts ignore them, one alone or a weak password stops the start', async (t) => {
  const w = await world(t);
  const pw = password();
  const given = { email: 'admin@example.test', password: pw };
  assert.deepEqual(await w.setup.applyHeadless(given), { created: true });
  assert.equal(await hasActiveSuperuser(w.store), true);
  assert.equal(w.stage.current(), 'system');
  assert.deepEqual(await w.setup.applyHeadless(given), { created: false });
  assert.equal(w.lines.filter((line) => line.msg === 'headless_admin_ignored').length, 1);
  assert.equal(await count(w.store, 'identities'), 1);
  assert.ok(!JSON.stringify(w.lines).includes(pw));
  assert.equal((await w.auth.signIn({ email: given.email, password: pw })).identity.actorType, 'staff');

  const fresh = await world(t);
  await assert.rejects(
    fresh.setup.applyHeadless({ email: 'admin@example.test', password: null }),
    (error) => error.code === 'headless_admin_incomplete' && error.exitCode === 2,
  );
  await assert.rejects(
    fresh.setup.applyHeadless({ email: 'admin@example.test', password: 'short' }),
    (error) => error.code === 'headless_admin_invalid' && error.exitCode === 2,
  );
  assert.equal(await count(fresh.store, 'identities'), 0);
  assert.deepEqual(await fresh.setup.applyHeadless({ email: null, password: null }), { created: false });
});
