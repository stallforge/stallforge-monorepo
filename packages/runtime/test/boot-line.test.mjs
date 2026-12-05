import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { envName } from '../src/config/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = (rel) => pathToFileURL(path.join(root, rel)).href;
const script = `
import { loadConfig, summarizeConfig } from ${JSON.stringify(url('src/config/index.mjs'))};
import { createLogger } from ${JSON.stringify(url('src/log/index.mjs'))};
const config = loadConfig(process.env);
createLogger({ level: config.logLevel }).info('configuration loaded', { config: summarizeConfig(config) });
`;
const dirs = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const secret = `k1:${Buffer.alloc(32, 7).toString('base64')}`;
const boot = (extra) =>
  spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { PATH: process.env.PATH, ...extra },
    encoding: 'utf8',
  });

test('a real process loads the configuration and writes one JSON line without the secret', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-'));
  dirs.push(dir);
  const run = boot({ [envName('DATA_DIR')]: dir, [envName('PORT')]: '4100', [envName('MASTER_KEY')]: secret });
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.msg, 'configuration loaded');
  assert.equal(entry.config.port, 4100);
  assert.ok(entry.config.present.includes('masterKey'));
  assert.ok(!run.stdout.includes(secret));
  assert.equal(run.stderr, '');
});

test('a bad value stops the process and the message names the variable but not the secret', () => {
  const run = boot({ [envName('PORT')]: 'abc', [envName('MASTER_KEY')]: secret });
  assert.notEqual(run.status, 0);
  assert.ok(run.stderr.includes(envName('PORT')));
  assert.ok(run.stderr.includes('whole number'));
  assert.ok(!run.stderr.includes(secret));
});
