import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brand } from '#contracts/brand';
import {
  ConfigError,
  derivePaths,
  envName,
  envPrefix,
  loadConfig,
  pluginSecretEnvName,
  readEnvValue,
  summarizeConfig,
} from '../src/config/index.mjs';
import { SETTINGS } from '../src/config/schema.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const problemsOf = (env) => {
  try {
    loadConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.problems;
  }
  return [];
};

test('defaults load, values are typed, paths derive from the data folder, names carry the brand prefix', () => {
  const config = loadConfig({});
  assert.deepEqual(
    [config.port, config.host, config.logLevel, config.auditRetentionDays, config.masterKey],
    [3000, '127.0.0.1', 'info', 365, null],
  );
  assert.equal(config.gateDrainMs, 10_000);
  assert.equal(config.activation, 'swap');
  assert.equal(config.jobs, 'inline');
  assert.equal(config.workerHealthPort, 8081);
  assert.equal(config.cachePollMs, 1000);
  assert.deepEqual(
    [
      config.housekeepingOutboxDays,
      config.housekeepingIdempotencyDays,
      config.housekeepingSessionDays,
      config.housekeepingRunMinutes,
    ],
    [7, 7, 30, 60],
  );
  assert.equal(config.databaseConnectionPath, null);
  assert.equal(loadConfig({ [envName('GATE_DRAIN_MS')]: '2500' }).gateDrainMs, 2500);
  assert.equal(loadConfig({ [envName('ACTIVATION')]: 'restart' }).activation, 'restart');
  assert.equal(loadConfig({ [envName('JOBS')]: 'worker' }).jobs, 'worker');
  assert.ok(problemsOf({ [envName('GATE_DRAIN_MS')]: '100' }).length >= 1);
  assert.ok(problemsOf({ [envName('GATE_DRAIN_MS')]: '200000' }).length >= 1);
  assert.ok(problemsOf({ [envName('ACTIVATION')]: 'hot' }).length >= 1);
  assert.ok(problemsOf({ [envName('JOBS')]: 'sidecar' }).length >= 1);
  assert.ok(problemsOf({ [envName('CACHE_POLL_MS')]: '60001' }).length >= 1);
  assert.equal(config.paths.systemDb, path.join(config.dataDir, 'system.db'));
  assert.ok(Object.isFrozen(config) && path.isAbsolute(config.dataDir));
  assert.deepEqual(derivePaths(config.dataDir), config.paths);
  assert.equal(envPrefix(), brand.slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_'));
  assert.equal(pluginSecretEnvName('my-plugin', 'api_key'), `${envPrefix()}_SECRET_MY_PLUGIN_API_KEY`);
  const set = loadConfig({
    [envName('PORT')]: '4100',
    [envName('PUBLIC_URL')]: 'https://shop.example.invalid/',
    [envName('LOG_LEVEL')]: 'debug',
  });
  assert.deepEqual(
    [set.port, set.publicUrl, set.logLevel, set.sources.port, set.sources.host],
    [4100, 'https://shop.example.invalid', 'debug', 'env', 'default'],
  );
});

test('every problem is reported at once with the variable and the rule', () => {
  const problems = problemsOf({
    [envName('PORT')]: 'abc',
    [envName('LOG_LEVEL')]: 'loud',
    [envName('PUBLIC_URL')]: 'ftp://x.example.invalid',
    [envName('ADMIN_EMAIL')]: 'nope',
    [envName('PLUGIN_TIMEOUT_MS')]: '5',
    [envName('DRAIN_MS')]: '999999999',
  });
  const expected = ['ADMIN_EMAIL', 'DRAIN_MS', 'LOG_LEVEL', 'PLUGIN_TIMEOUT_MS', 'PORT', 'PUBLIC_URL'].map((name) =>
    envName(name),
  );
  assert.deepEqual(problems.map((item) => item.variable).sort(), expected.sort());
  for (const item of problems) assert.ok(item.rule.length > 0);
  for (const env of [
    { [envName('PUBLIC_URL')]: 'https://user:pw@shop.example.invalid' },
    { [envName('PORT')]: '0' },
    { [envName('PORT')]: '65536' },
  ]) {
    assert.equal(problemsOf(env).length, 1);
  }
});

test('an unknown variable with the prefix stops the start; other variables and plugin secrets are fine', () => {
  const problems = problemsOf({ [envName('DATADIR')]: '/x', OTHER_THING: '1', [envName('PORT_FILE')]: '/x' });
  assert.deepEqual(problems.map((item) => item.variable).sort(), [envName('DATADIR'), envName('PORT_FILE')].sort());
  assert.match(problems[0].rule, /not a known setting/);
  assert.deepEqual(
    problemsOf({ [envName('SECRET_SOME_PLUGIN_KEY')]: 'x', [envName('SECRET_SOME_PLUGIN_KEY_FILE')]: '/y' }),
    [],
  );
});

test('a secret can come from a file (one trailing newline dropped); misuse is a problem', () => {
  const dir = tmp();
  const file = path.join(dir, 'key.txt');
  fs.writeFileSync(file, 'k1:abc\n');
  const name = envName('MASTER_KEY');
  const config = loadConfig({ [`${name}_FILE`]: file });
  assert.deepEqual([config.masterKey, config.sources.masterKey], ['k1:abc', 'file']);
  assert.deepEqual(readEnvValue({ X_FILE: file }, 'X'), { value: 'k1:abc', source: 'file' });
  const empty = path.join(dir, 'empty');
  fs.writeFileSync(empty, '\n');
  assert.match(problemsOf({ [name]: 'a', [`${name}_FILE`]: '/x' })[0].rule, /not both/);
  assert.match(problemsOf({ [`${name}_FILE`]: path.join(dir, 'missing') })[0].rule, /could not be read \(ENOENT\)/);
  assert.match(problemsOf({ [`${name}_FILE`]: empty })[0].rule, /is empty/);
});

test('no message or summary ever contains a secret value', () => {
  const secret = 'top-secret-value-1234567890';
  try {
    loadConfig({ [envName('MASTER_KEY')]: secret, [envName('PORT')]: 'abc' });
    assert.fail('expected a ConfigError');
  } catch (error) {
    assert.ok(!String(error.message).includes(secret) && !JSON.stringify(error.problems).includes(secret));
  }
  const summary = summarizeConfig(loadConfig({ [envName('MASTER_KEY')]: secret, [envName('ADMIN_PASSWORD')]: secret }));
  assert.ok(!JSON.stringify(summary).includes(secret));
  assert.deepEqual(summary.present.sort(), ['adminPassword', 'masterKey']);
  assert.ok(summary.absent.includes('signingKey') && summary.port === 3000);
});

test('the unreviewed-plugins flag parses true and false, refuses other values and defaults to false', () => {
  assert.equal(loadConfig({}).allowUnreviewedPlugins, false);
  assert.equal(loadConfig({ [envName('ALLOW_UNREVIEWED_PLUGINS')]: 'true' }).allowUnreviewedPlugins, true);
  assert.equal(loadConfig({ [envName('ALLOW_UNREVIEWED_PLUGINS')]: 'false' }).allowUnreviewedPlugins, false);
  const problems = problemsOf({ [envName('ALLOW_UNREVIEWED_PLUGINS')]: 'yes' });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].variable, envName('ALLOW_UNREVIEWED_PLUGINS'));
  assert.match(problems[0].rule, /true or false/);
});

test('every variable appears in the configuration document', () => {
  const doc = fs.readFileSync(path.join(root, 'docs', 'configuration.md'), 'utf8');
  for (const setting of SETTINGS) assert.ok(doc.includes(`<PREFIX>_${setting.name}`), setting.name);
  assert.ok(doc.includes('_FILE'));
});
