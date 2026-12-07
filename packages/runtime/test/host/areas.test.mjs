import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { hashPassword } from '../../src/crypto/password.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import {
  createAuditArea,
  createCryptoArea,
  createI18nArea,
  createSecrets,
  createSettingsArea,
} from '../../src/host/areas.mjs';
import { HostError, toHostError } from '../../src/host/errors.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { findShapeProblem } from '../../src/host/shape.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { hostParts, putSecret, SECRET } from './helpers.mjs';

const manifests = {
  alpha: {
    name: 'alpha',
    settings: [
      { key: 'api_secret', type: 'secret' },
      { key: 'mode', type: 'enum', values: ['test', 'live'], default: 'test' },
      { key: 'label', type: 'string' },
      { key: 'size', type: 'number', default: 25 },
    ],
  },
  beta: { name: 'beta', settings: [] },
};
const code = (promiseOrFn) =>
  Promise.resolve()
    .then(promiseOrFn)
    .then(
      () => null,
      (error) => error.code,
    );

async function world(t) {
  const { parts, manifestOf } = await hostParts(t, manifests);
  const secrets = createSecrets({ vault: parts.vault, store: parts.store, manifestOf });
  return { parts, manifestOf, secrets };
}

test('settings: stored value, declared default, null, and a secret that is never readable', async (t) => {
  const { parts, manifestOf } = await world(t);
  const area = createSettingsArea({ settings: parts.settings, store: parts.store, manifestOf });
  assert.equal(await area.call('alpha', 'get', ['mode']), 'test');
  assert.equal(await area.call('alpha', 'get', ['label']), null);
  assert.equal(await area.call('alpha', 'get', ['size']), 25);
  await parts.store.transaction((tx) =>
    parts.settings.set(tx, { owner: 'alpha', key: 'mode', value: 'live', actor: { type: 'system' } }),
  );
  assert.equal(await area.call('alpha', 'get', ['mode']), 'live');
  await putSecret(parts, 'alpha', 'api_secret');
  assert.equal(await code(() => area.call('alpha', 'get', ['api_secret'])), 'secret_not_readable');
  assert.equal(await code(() => area.call('alpha', 'get', ['nope'])), 'unknown_setting');
  assert.equal(await code(() => area.call('beta', 'get', ['mode'])), 'unknown_setting');
});

test('crypto: hmac with a vault secret, sha256, random bytes and constant-time compare', async (t) => {
  const { parts, secrets } = await world(t);
  const area = createCryptoArea({ secrets });
  await putSecret(parts, 'alpha', 'api_secret');
  const expected = crypto.createHmac('sha256', SECRET).update('payload').digest('hex');
  assert.equal(await area.call('alpha', 'hmac', [{ secret: 'api_secret', data_text: 'payload' }]), expected);
  assert.equal(
    await area.call('alpha', 'hmac', [
      { secret: 'api_secret', data_base64: Buffer.from('payload').toString('base64'), encoding: 'base64' },
    ]),
    crypto.createHmac('sha256', SECRET).update('payload').digest('base64'),
  );
  assert.equal(
    await area.call('alpha', 'sha256', [{ data_text: 'abc' }]),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(Buffer.from(await area.call('alpha', 'random_bytes', [{ length: 24 }]), 'base64').length, 24);
  assert.equal(await area.call('alpha', 'compare', [{ a: 'x', b: 'x' }]), true);
  assert.equal(await area.call('alpha', 'compare', [{ a: 'x', b: 'y' }]), false);
  for (const [method, input, wanted] of [
    ['hmac', { secret: 'label', data_text: 'x' }, 'unknown_setting'],
    ['hmac', { secret: 'api_secret', data_text: 'x', data_base64: 'eA==' }, 'bad_input'],
    ['hmac', { secret: 'api_secret', data_text: 'x', encoding: 'binary' }, 'bad_input'],
    ['sha256', { data_base64: '***' }, 'bad_input'],
    ['random_bytes', { length: 0 }, 'bad_input'],
    ['random_bytes', { length: 2000 }, 'bad_input'],
    ['compare', { a: 1, b: 'x' }, 'bad_input'],
  ]) {
    assert.equal(await code(() => area.call('alpha', method, [input])), wanted, `${method} ${JSON.stringify(input)}`);
  }
  assert.equal(
    await code(() => area.call('beta', 'hmac', [{ secret: 'api_secret', data_text: 'x' }])),
    'unknown_setting',
  );
});

test('crypto: a declared secret with no stored value is secret_not_set', async (t) => {
  const { secrets } = await world(t);
  assert.equal(
    await code(() => createCryptoArea({ secrets }).call('alpha', 'hmac', [{ secret: 'api_secret', data_text: 'x' }])),
    'secret_not_set',
  );
});

test('audit: the plugin namespace is added, the actor is the plugin, and bad input is refused', async (t) => {
  const { parts } = await world(t);
  const area = createAuditArea({ audit: parts.audit });
  assert.deepEqual(
    await area.call('alpha', 'record', [{ action: 'order.checked', target: 'order:1', details: { note: 'ok' } }]),
    { recorded: true },
  );
  const [row] = await parts.audit.list({ action: 'plugin.order.checked' });
  assert.deepEqual([row.actor.type, row.actor.id, row.target, row.outcome], ['plugin', 'alpha', 'order:1', 'success']);
  assert.deepEqual(row.details, { details: { note: 'ok' } });
  for (const input of [
    { action: 'Bad Action' },
    { action: 'a.b.c.d' },
    { action: 'x', target: 5 },
    { action: 'x', details: { amount: 5 } },
    { action: 'x', details: { created_at: 'yesterday' } },
    null,
  ]) {
    assert.equal(await code(() => area.call('alpha', 'record', [input])), 'bad_input', JSON.stringify(input));
  }
  assert.equal((await parts.audit.list({ action: 'plugin.x' })).length, 0);
});

test('i18n: variables are substituted, the key is the fallback, and added translations are used', async () => {
  const area = createI18nArea();
  assert.equal(area.call('alpha', 'translate', ['hello {name}', { vars: { name: 'Ada' } }]), 'hello Ada');
  assert.equal(area.call('alpha', 'translate', ['hello {name}']), 'hello {name}');
  area.set('alpha', 'de', { greeting: 'Hallo {name}' });
  assert.equal(area.call('alpha', 'translate', ['greeting', { locale: 'de', vars: { name: 'Ada' } }]), 'Hallo Ada');
  assert.throws(
    () => area.call('alpha', 'translate', [5]),
    (e) => e.code === 'bad_input',
  );
});

test('shape rules and error mapping', () => {
  assert.equal(findShapeProblem({ amount: '5', n: 3 }), null);
  assert.equal(findShapeProblem({ items: [{ total: 5 }] }).reason, 'money_not_string');
  assert.equal(findShapeProblem({ created_at: 'x' }).reason, 'date_not_iso');
  assert.equal(toHostError(new HostError('conflict', 'x')).code, 'conflict');
  assert.equal(toHostError(Object.assign(new Error('secret path /etc'), { code: 'ENOENT' })).code, 'internal_error');
  assert.equal(
    toHostError(Object.assign(new Error('busy'), { code: 'store_busy', apiCode: 'unavailable' })).code,
    'unavailable',
  );
  assert.ok(!toHostError(new Error('secret path /etc')).message.includes('/etc'));
});

test('crypto: password_hash uses argon2id only, password_verify verifies argon2id and scrypt, and neither leaks secrets', async (t) => {
  const { parts, secrets } = await world(t);
  const area = createCryptoArea({ secrets });
  const secretPassword = 'correct horse battery staple';

  const { hash } = await area.call('alpha', 'password_hash', [{ password: secretPassword }]);
  assert.ok(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$'));

  assert.deepEqual(await area.call('alpha', 'password_verify', [{ password: secretPassword, hash }]), {
    ok: true,
    needs_rehash: false,
  });
  assert.deepEqual(await area.call('alpha', 'password_verify', [{ password: 'wrong password here', hash }]), {
    ok: false,
    needs_rehash: false,
  });
  assert.deepEqual(await area.call('alpha', 'password_verify', [{ password: secretPassword, hash: '' }]), {
    ok: false,
    needs_rehash: false,
  });
  assert.deepEqual(await area.call('alpha', 'password_verify', [{ password: secretPassword, hash: 'garbage' }]), {
    ok: false,
    needs_rehash: false,
  });

  const legacyScrypt = await hashPassword(secretPassword, { algorithm: 'scrypt' });
  assert.deepEqual(await area.call('alpha', 'password_verify', [{ password: secretPassword, hash: legacyScrypt }]), {
    ok: true,
    needs_rehash: true,
  });

  for (const badPassword of ['short123456', 'a'.repeat(129)]) {
    await assert.rejects(
      () => area.call('alpha', 'password_hash', [{ password: badPassword }]),
      (err) =>
        err.code === 'bad_input' && err.details?.reason === 'password_policy' && !err.message.includes(badPassword),
    );
  }

  for (const [method, input] of [
    ['password_hash', {}],
    ['password_hash', { password: 123 }],
    ['password_hash', { password: secretPassword, extra: true }],
    ['password_hash', null],
    ['password_verify', {}],
    ['password_verify', { password: secretPassword }],
    ['password_verify', { password: secretPassword, hash: 42 }],
    ['password_verify', { password: 42, hash }],
    ['password_verify', { password: secretPassword, hash, extra: 1 }],
  ]) {
    await assert.rejects(
      () => area.call('alpha', method, [input]),
      (err) =>
        err.code === 'bad_input' &&
        err.details?.reason === 'bad_shape' &&
        !err.message.includes(secretPassword) &&
        !err.message.includes(hash),
      `${method} ${JSON.stringify(input)}`,
    );
  }

  assert.equal(await code(() => area.call('alpha', 'nope', [{}])), 'unknown_method');

  let hashCalled = false;
  const noArgon = createCryptoArea({
    secrets,
    passwords: {
      argon2Available: () => false,
      hash: async () => {
        hashCalled = true;
        return 'should-not-happen';
      },
      verify: async () => ({ ok: false, needsRehash: false }),
    },
  });
  assert.equal(await code(() => noArgon.call('alpha', 'password_hash', [{ password: secretPassword }])), 'unavailable');
  assert.equal(hashCalled, false);

  const auditRows = await parts.audit.list({});
  for (const row of auditRows) {
    const text = JSON.stringify(row);
    assert.ok(!text.includes(secretPassword));
    assert.ok(!text.includes(hash));
  }
});

test('crypto: password methods require crypto:use capability on createHostAreas', async (t) => {
  const { parts } = await hostParts(t, {
    alpha: { name: 'alpha', capabilities: ['crypto:use'], settings: [] },
    plain: { name: 'plain', capabilities: [], settings: [] },
  });
  const backend = createSqliteDataBackend({ store: parts.store });
  const host = createHostAreas({
    store: parts.store,
    audit: parts.audit,
    vault: parts.vault,
    settings: parts.settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: (name) =>
        name === 'alpha'
          ? { capabilities: ['crypto:use'], settings: [] }
          : name === 'plain'
            ? { capabilities: [], settings: [] }
            : null,
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLogger,
  });
  t.after(() => host.close());

  const { hash } = await host.invoke('alpha', 'crypto.password_hash', [{ password: 'correct horse battery' }]);
  assert.ok(hash.startsWith('$argon2id$'));
  assert.deepEqual(
    await host.invoke('alpha', 'crypto.password_verify', [{ password: 'correct horse battery', hash }]),
    { ok: true, needs_rehash: false },
  );

  await assert.rejects(
    () => host.invoke('plain', 'crypto.password_hash', [{ password: 'correct horse battery' }]),
    (err) => err.code === 'capability_denied',
  );
  await assert.rejects(
    () => host.invoke('plain', 'crypto.password_verify', [{ password: 'correct horse battery', hash }]),
    (err) => err.code === 'capability_denied',
  );
});
