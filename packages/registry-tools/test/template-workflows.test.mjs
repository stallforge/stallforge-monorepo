import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initRegistry, TEMPLATE_ROOT } from '../src/init.mjs';
import { rmTree, tempDir } from './helpers.mjs';

const MONOREPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PIN_HEX = /^[0-9a-f]{40}$/;

function readTpl(rel) {
  return fs.readFileSync(path.join(TEMPLATE_ROOT, rel), 'utf8');
}

function jobSlice(text, jobName) {
  const lines = text.split('\n');
  const start = lines.indexOf(`  ${jobName}:`);
  assert.ok(start >= 0, `missing job ${jobName}`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}[a-z]/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function usesLines(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- uses:') || line.startsWith('uses:'));
}

function pinnedActionsFromRepo() {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const file of ['ci.yml', 'pages.yml']) {
    const text = fs.readFileSync(path.join(MONOREPO, '.github/workflows', file), 'utf8');
    for (const line of text.split('\n')) {
      const match = line.match(/uses:\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([0-9a-f]{40})/);
      if (!match) continue;
      const [, name, hash] = match;
      if (name.startsWith('./')) continue;
      map.set(name, hash);
    }
  }
  return map;
}

test('gate trigger is pull_request only; never pull_request_target', () => {
  const text = readTpl('_github/workflows/gate.yml.tpl');
  assert.match(text, /^on:\n {2}pull_request:\n/m);
  assert.equal(text.includes('pull_request_target'), false);
});

test('gate permissions are contents read only', () => {
  const text = readTpl('_github/workflows/gate.yml.tpl');
  assert.match(text, /permissions:\n {2}contents: read\n/);
});

test('gate workflow has no secrets and no environment', () => {
  const text = readTpl('_github/workflows/gate.yml.tpl');
  assert.equal(text.includes('secrets.'), false);
  assert.equal(/\benvironment\s*:/.test(text), false);
});

test('gate run steps do not interpolate github.event', () => {
  const text = readTpl('_github/workflows/gate.yml.tpl');
  const runBlocks = text.split('\n').filter((line) => /^\s+run:/.test(line) || line.startsWith('          '));
  const joined = runBlocks.join('\n');
  assert.equal(joined.includes('${{ github.event'), false);
});

test('publish triggers are push main, schedule and workflow_dispatch only', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  assert.match(text, /push:\n {4}branches: \[main\]/);
  assert.match(text, /schedule:/);
  assert.match(text, /workflow_dispatch:/);
  assert.equal(text.includes('pull_request'), false);
  assert.equal(text.includes('pull_request_target'), false);
});

test('publish concurrency does not cancel in progress', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  assert.match(text, /concurrency:\n {2}group: registry-publish\n {2}cancel-in-progress: false\n/);
});

test('publish job graph is build, rebuild, sign, then deploy, and sign needs both build and rebuild', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  const buildAt = text.indexOf('\n  build:');
  const rebuildAt = text.indexOf('\n  rebuild:');
  const signAt = text.indexOf('\n  sign:');
  const deployAt = text.indexOf('\n  deploy:');
  assert.ok(buildAt > 0 && rebuildAt > buildAt && signAt > rebuildAt && deployAt > signAt);
  assert.match(jobSlice(text, 'rebuild'), /needs: build\n/);
  assert.match(jobSlice(text, 'sign'), /needs: \[build, rebuild\]\n/);
  assert.match(jobSlice(text, 'deploy'), /needs: sign/);
});

test('the rebuild job has no secrets, no environment and no permission above read', () => {
  const rebuild = jobSlice(readTpl('_github/workflows/publish.yml.tpl'), 'rebuild');
  assert.equal(rebuild.includes('secrets.'), false);
  assert.equal(/\benvironment\s*:/.test(rebuild), false);
  assert.match(rebuild, /permissions:\n {6}contents: read\n/);
  assert.equal(/: (write|admin)\b/.test(rebuild), false);
});

test('the rebuild runs with no network in an unprivileged process with an empty environment', () => {
  const steps = [
    jobSlice(readTpl('_github/workflows/publish.yml.tpl'), 'rebuild'),
    readTpl('_github/workflows/gate.yml.tpl'),
  ];
  for (const text of steps) {
    assert.ok(text.includes('rebuild fetch'), 'fetch runs with network before isolation');
    assert.ok(text.includes('unshare --net'));
    assert.ok(text.includes('setpriv'));
    assert.ok(text.includes('env -i'));
    assert.ok(text.includes('--require-os-isolation'));
    assert.ok(text.indexOf('rebuild fetch') < text.indexOf('unshare --net'), 'fetch comes before isolation');
    const run = text.split('\n').find((line) => line.includes('rebuild run'));
    assert.ok(run, 'a line runs rebuild run');
    assert.equal(run.includes('unshare'), false, 'the namespace wraps the command on the earlier lines');
  }
});

test('the build job hands the prepared entries to the rebuild job under their own artifact', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  assert.match(jobSlice(text, 'build'), /name: prepared-entries\n\s+path: built\n/);
  assert.match(jobSlice(text, 'rebuild'), /name: prepared-entries\n\s+path: built\n/);
});

test('the sign job still holds the only secret reference of the publish workflow', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  assert.equal((text.match(/secrets\./g) ?? []).length, 1);
});

test('secrets appear only inside the sign job', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  const build = jobSlice(text, 'build');
  const sign = jobSlice(text, 'sign');
  const deploy = jobSlice(text, 'deploy');
  assert.equal(build.includes('secrets.'), false);
  assert.equal(deploy.includes('secrets.'), false);
  assert.equal((sign.match(/secrets\./g) ?? []).length, 1);
  assert.match(sign, /secrets\.SIGNING_KEY_PEM/);
});

test('sign declares registry-signing environment; build does not', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  assert.match(jobSlice(text, 'sign'), /environment: registry-signing/);
  assert.equal(/\benvironment\s*:/.test(jobSlice(text, 'build')), false);
});

test('sign writes the key with mode 0600 into runner temp and deletes it always', () => {
  const text = readTpl('_github/workflows/publish.yml.tpl');
  const sign = jobSlice(text, 'sign');
  assert.match(sign, /RUNNER_TEMP/);
  assert.match(sign, /chmod 0600/);
  assert.match(sign, /if: always\(\)/);
  assert.match(sign, /rm -f "\$RUNNER_TEMP\/signing-key\.pem"/);
});

test('previous index fetch treats 404 as first run and other codes as failure', () => {
  for (const rel of ['_github/workflows/gate.yml.tpl', '_github/workflows/publish.yml.tpl']) {
    const text = readTpl(rel);
    assert.ok(text.includes('curl -sS -o previous/index.json'));
    assert.ok(text.includes("w '%{http_code}'"));
    assert.ok(text.includes('if [ "$code" = 404 ]; then rm -f previous/index.json'));
    assert.ok(text.includes('elif [ "$code" != 200 ]; then'));
  }
});

test('every uses line is owner/name@40-hex with a verified comment', () => {
  for (const rel of ['_github/workflows/gate.yml.tpl', '_github/workflows/publish.yml.tpl']) {
    const text = readTpl(rel);
    for (const line of usesLines(text)) {
      const match = line.match(/uses:\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([0-9a-f]{40})\s+#\s+v[\d.]+\s+verified/);
      assert.ok(match, `unpinned or unverified: ${line}`);
      assert.ok(PIN_HEX.test(match[2]));
    }
  }
});

test('pinned hashes match this repository except download-artifact', () => {
  const known = pinnedActionsFromRepo();
  const text = `${readTpl('_github/workflows/gate.yml.tpl')}\n${readTpl('_github/workflows/publish.yml.tpl')}`;
  for (const line of usesLines(text)) {
    const match = line.match(/uses:\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([0-9a-f]{40})/);
    assert.ok(match, line);
    const [, name, hash] = match;
    if (name === 'actions/download-artifact') {
      assert.equal(hash, '9000827ccba6bdab643e8b6fd33ac0654aef8333');
      assert.match(line, /# v8\.0\.2 verified/);
      continue;
    }
    assert.equal(known.get(name), hash, `${name} hash must match monorepo workflows`);
  }
});

test('CODEOWNERS lists maintainer paths and leaves entries open', () => {
  const text = readTpl('CODEOWNERS.tpl');
  for (const pathName of [
    '/reviews/',
    '/reviewers.json',
    '/keys/',
    '/.github/',
    '/package.json',
    '/package-lock.json',
    '/CODEOWNERS',
  ]) {
    assert.match(text, new RegExp(`${pathName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} @\\{\\{org\\}\\}/maintainers`));
  }
  assert.equal(text.includes('/entries/'), false);
});

test('rendered contributor guide names the pointer path and gate checks', () => {
  const root = tempDir('workflow-contrib-');
  try {
    initRegistry({ out: root, org: 'acme' });
    const guide = fs.readFileSync(path.join(root, 'CONTRIBUTING.md'), 'utf8');
    assert.match(guide, /entries\/<plugin-name>\.json/);
    assert.match(guide, /gate/);
    assert.match(guide, /source pin/);
    assert.match(guide, /review check/);
  } finally {
    rmTree(root);
  }
});

test('neither workflow template contains pull_request_target', () => {
  assert.equal(readTpl('_github/workflows/gate.yml.tpl').includes('pull_request_target'), false);
  assert.equal(readTpl('_github/workflows/publish.yml.tpl').includes('pull_request_target'), false);
});
