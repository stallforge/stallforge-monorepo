// The real form modules run against the real settings-form routes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { errorsOf, fieldOf } from '../src/forms/errors.ts';
import { describe } from '../src/forms/model.ts';
import { INITIAL, nextSave } from '../src/forms/save-machine.ts';
import { buildSaveBody, initialState, setRaw, setSecret } from '../src/forms/values.ts';
import { createStaff, signInBearer, startServer } from './helpers/served.mjs';

const OWNER = 'settings-form-demo';
const SECRET = 'sk_test_do_not_leak_0123456789';
const path = `/api/admin/settings-form/${OWNER}`;

async function call(server, token, method, url, body, key) {
  const response = await fetch(`${server.url}${url}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(key === undefined ? {} : { 'idempotency-key': key }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  server.captured.push(text);
  return { status: response.status, text, body: text === '' ? null : JSON.parse(text) };
}

test('load, save, conflict, field errors and a secret that never comes back', async (t) => {
  const server = await startServer(t, { plugins: [OWNER] });
  server.captured = [];
  const writer = await createStaff(server, {
    email: 'writer@example.test',
    permissions: ['setting:read', 'setting:write'],
  });
  const token = await signInBearer(server, writer);

  const list = await call(server, token, 'GET', '/api/admin/settings-form');
  assert.equal(list.status, 200);
  assert.ok(list.body.groups.some((g) => g.owner === OWNER));
  const demo = list.body.groups.find((g) => g.owner === OWNER);
  assert.equal(typeof demo.attention, 'boolean');

  const first = await call(server, token, 'GET', path);
  const desc = describe(first.body);
  assert.ok(desc.fields.length > 0);
  assert.equal(desc.readonly, false);
  assert.equal(desc.secretsSet.api_key, false);

  let state = setSecret(setRaw(initialState(desc), 'timeout_ms', '5000'), 'api_key', {
    mode: 'replace',
    text: SECRET,
  });
  // Live mode makes endpoint visible and required; include it so the merged save validates.
  state = setRaw(state, 'mode', 'live');
  state = setRaw(state, 'endpoint', 'https://example.test/hook');
  const visible = new Set(desc.fields.map((f) => f.id));
  const built = buildSaveBody(desc, state, visible);
  assert.ok(built.ok, JSON.stringify(built));
  assert.deepEqual(Object.keys(built.body).sort(), ['expected_version', 'secrets', 'values']);
  const saved = await call(server, token, 'PUT', path, built.body, randomUUID());
  assert.equal(saved.status, 200, saved.text);
  assert.equal(
    nextSave({ status: 'saving' }, { type: 'answer', op: 'save', status: saved.status, body: saved.body }).status,
    'saved',
  );

  const second = await call(server, token, 'GET', path);
  assert.notEqual(describe(second.body).version, desc.version);
  assert.equal(describe(second.body).values.timeout_ms, 5000);
  assert.equal(describe(second.body).secretsSet.api_key, true);

  const stale = await call(server, token, 'PUT', path, { ...built.body, secrets: {} }, randomUUID());
  assert.equal(stale.status, 409);
  assert.equal(
    nextSave({ status: 'saving' }, { type: 'answer', op: 'save', status: 409, body: stale.body }).status,
    'conflict',
  );

  const fresh = describe(second.body);
  const bad = buildSaveBody(
    fresh,
    setRaw(initialState(fresh), 'timeout_ms', '999999999'),
    new Set(fresh.fields.map((f) => f.id)),
  );
  assert.ok(bad.ok);
  const refused = await call(server, token, 'PUT', path, bad.body, randomUUID());
  assert.ok([400, 422].includes(refused.status), refused.text);
  const errors = errorsOf(refused.body);
  assert.deepEqual(errors.map(fieldOf), ['timeout_ms']);
  assert.equal(
    nextSave({ status: 'saving' }, { type: 'answer', op: 'save', status: refused.status, body: refused.body }).status,
    'invalid',
  );

  assert.equal(
    server.captured.some((body) => body.includes(SECRET)),
    false,
    'the secret text appears in a response',
  );
  assert.ok(INITIAL.status === 'idle');
});

test('a role with only setting:read gets a read-only form and a 403 from the save route', async (t) => {
  const server = await startServer(t, { plugins: [OWNER] });
  server.captured = [];
  const reader = await createStaff(server, {
    email: 'reader2@example.test',
    permissions: ['setting:read'],
  });
  const token = await signInBearer(server, reader);
  const form = await call(server, token, 'GET', path);
  assert.equal(describe(form.body).readonly, true);
  const direct = await call(
    server,
    token,
    'PUT',
    path,
    { values: { timeout_ms: 5000 }, secrets: {}, expected_version: describe(form.body).version },
    randomUUID(),
  );
  assert.equal(direct.status, 403);
  assert.equal(
    nextSave({ status: 'saving' }, { type: 'answer', op: 'save', status: 403, body: direct.body }).status,
    'forbidden',
  );
});
