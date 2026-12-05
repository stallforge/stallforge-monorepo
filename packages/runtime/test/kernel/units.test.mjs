import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { checkBootRecord, tokenMatcher } from '../../src/kernel/boot-checks.mjs';
import { bootExitCode, KernelError } from '../../src/kernel/errors.mjs';
import { assertLoader, createNoLoader, LOADER_METHODS } from '../../src/kernel/plugin-seam.mjs';
import { restrictToStages } from '../../src/kernel/stage-routes.mjs';
import { createLogger, redact } from '../../src/log/index.mjs';
import * as obsLog from '../../src/obs/log.mjs';

const route = (path, stages) =>
  defineRoute({ method: 'GET', path, stages, policy: { authenticated: true }, handler: async () => undefined });

test('exit codes: configuration, key and required-plugin problems are 2, everything else 1', () => {
  assert.equal(bootExitCode(new KernelError('x', 'm')), 1);
  assert.equal(bootExitCode(new KernelError('x', 'm', 2)), 2);
  assert.equal(bootExitCode(Object.assign(new Error('m'), { code: 'config_invalid' })), 2);
  assert.equal(bootExitCode(Object.assign(new Error('m'), { code: 'vault_key_missing' })), 2);
  assert.equal(bootExitCode(new Error('m')), 1);
});

test('the boot record must be sqlite or postgres and active or migrating', () => {
  assert.deepEqual(checkBootRecord({ provider: 'sqlite', generation: 1, state: 'active' }), {
    provider: 'sqlite',
    generation: 1,
    state: 'active',
  });
  assert.deepEqual(checkBootRecord({ provider: 'postgres', generation: 2, state: 'active' }), {
    provider: 'postgres',
    generation: 2,
    state: 'active',
  });
  assert.deepEqual(checkBootRecord({ provider: 'sqlite', generation: 1, state: 'migrating' }), {
    provider: 'sqlite',
    generation: 1,
    state: 'migrating',
  });
  for (const [record, code] of [
    [null, 'boot_record_missing'],
    [{ provider: 'mysql', generation: 1, state: 'active' }, 'boot_record_provider'],
    [{ provider: 'sqlite', generation: 1, state: 'retired' }, 'boot_record_state'],
  ]) {
    assert.throws(
      () => checkBootRecord(record),
      (error) => error.code === code,
    );
  }
});

test('the metrics token matcher needs 32 characters and compares exactly', () => {
  assert.equal(tokenMatcher(null), null);
  assert.throws(
    () => tokenMatcher('short'),
    (error) => error.code === 'metrics_token_short' && error.exitCode === 2,
  );
  const value = 'a'.repeat(40);
  const matcher = tokenMatcher(value);
  assert.equal(matcher.matches(value), true);
  assert.equal(matcher.matches(`${value}x`), false);
  assert.equal(matcher.matches(undefined), false);
});

test('routes outside the setup list lose the setup stage; listed and non-setup routes are unchanged', () => {
  assert.deepEqual([...restrictToStages(route('/x/open', STAGES)).stages], ['system', 'commerce']);
  assert.deepEqual([...restrictToStages(route('/health/live', STAGES)).stages], [...STAGES]);
  assert.deepEqual([...restrictToStages(route('/x/open', STAGES), ['/x/open']).stages], [...STAGES]);
  const plain = route('/y/only', ['system']);
  assert.equal(restrictToStages(plain), plain);
  assert.throws(() => restrictToStages(route('/z/setup-only', ['setup'])), TypeError);
});

test('the loader seam names its four methods and the no-op loader satisfies them', async () => {
  assert.deepEqual([...LOADER_METHODS], ['start', 'stop', 'states', 'restartRecommended']);
  const loader = assertLoader(createNoLoader());
  assert.deepEqual(await loader.start({ stage: 'setup' }), { states: [] });
  assert.deepEqual(loader.states(), []);
  assert.equal(loader.restartRecommended(), false);
  assert.throws(() => assertLoader({ start() {}, stop() {}, states() {} }), /restartRecommended/);
});

test('the route layer logger module is a shim over the one process logger', () => {
  assert.equal(obsLog.createLogger, createLogger);
  assert.equal(obsLog.redact, redact);
  assert.equal(typeof obsLog.revealed, 'function');
  obsLog.silentLogger.info('ignored');
  assert.equal(obsLog.silentLogger.child({}), obsLog.silentLogger);
  const source = fs.readFileSync(new URL('../../src/obs/log.mjs', import.meta.url), 'utf8');
  assert.ok(!/SENSITIVE_KEY\s*=/.test(source), 'the shim must not hold a second redactor');
});
