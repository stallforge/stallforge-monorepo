import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const contractsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = path.resolve(contractsRoot, '../..');
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('the monorepo DCO file is the developer certificate text', () => {
  const text = read(monorepoRoot, 'DCO');
  assert.match(text, /Developer Certificate of Origin/);
  assert.match(text, /Version 1\.1/);
});

test('the monorepo commit-msg hook is executable and runs commitlint', {
  skip: process.platform === 'win32' ? 'not run: windows' : false,
}, () => {
  const mode = fs.statSync(path.join(monorepoRoot, '.husky/commit-msg')).mode;
  assert.ok((mode & 0o111) !== 0, 'hook is not executable');
  assert.match(read(monorepoRoot, '.husky/commit-msg'), /commitlint --edit/);
});

function lint(message) {
  const bin = path.join(monorepoRoot, 'node_modules', '.bin', 'commitlint');
  return spawnSync(bin, [], { cwd: monorepoRoot, input: message, encoding: 'utf8' });
}
const signed = '\n\nSigned-off-by: Test Person <test@example.invalid>\n';
const requirementText = ['PLG', '03'].join('-');
const decisionText = ['D', '9'].join('-');

test('commitlint accepts a lowercase conventional signed message', () => {
  const result = lint(`chore: add check${signed}`);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('commitlint rejects an unsigned message', () => {
  assert.notEqual(lint('chore: add check\n').status, 0);
});

test('commitlint rejects an uppercase subject', () => {
  assert.notEqual(lint(`chore: Add check${signed}`).status, 0);
});

test('commitlint rejects a header longer than 72 characters', () => {
  const subject = `chore: ${'a'.repeat(70)}`;
  assert.ok(subject.length > 72);
  assert.notEqual(lint(`${subject}${signed}`).status, 0);
});

test('commitlint rejects a phase reference', () => {
  const phase = ['phase', '3'].join(' ');
  assert.notEqual(lint(`chore: work from ${phase}${signed}`).status, 0);
});

test('commitlint rejects a requirement number', () => {
  assert.notEqual(lint(`chore: cover ${requirementText}${signed}`).status, 0);
});

test('commitlint rejects a decision number', () => {
  assert.notEqual(lint(`chore: follow ${decisionText}${signed}`).status, 0);
});

test('commitlint rejects a plan scope', () => {
  assert.notEqual(lint(`feat(1-0): add thing${signed}`).status, 0);
});

test('commitlint rejects a missing type', () => {
  assert.notEqual(lint(`add thing${signed}`).status, 0);
});

test('commit config requires a sign-off and pins stay exact', () => {
  const config = read(monorepoRoot, 'commitlint.config.cjs');
  assert.match(config, /REQUIRE_DCO = true/);
  const pkg = JSON.parse(read(monorepoRoot, 'package.json'));
  for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    assert.match(range, /^\d+\.\d+\.\d+$/, name);
  }
});

test('TypeScript 7 is the root compiler and the alias folder is TypeScript 6', {
  skip: fs.existsSync(path.join(monorepoRoot, 'tools/ts6/node_modules/typescript/package.json'))
    ? false
    : 'not run: run npm run ts6:install first',
}, () => {
  const tsc = spawnSync(path.join(monorepoRoot, 'node_modules', '.bin', 'tsc'), ['--version'], {
    encoding: 'utf8',
  });
  assert.match(tsc.stdout, /7\.0\.2/);
  const alias = JSON.parse(read(monorepoRoot, 'tools/ts6/node_modules/typescript/package.json'));
  assert.match(alias.version, /^6\./);
});

test('the ignored test-credentials file is listed before it is required', {
  skip: fs.existsSync(path.join(monorepoRoot, '.local/test-credentials.md'))
    ? false
    : 'not run: create .local/test-credentials.md with fake data only',
}, () => {
  const ignore = read(monorepoRoot, '.gitignore');
  assert.match(ignore, /\.local\//);
  assert.ok(fs.existsSync(path.join(monorepoRoot, '.local/test-credentials.md')));
});

test('contracts process documents exist with required headings', () => {
  const contributing = read(contractsRoot, 'CONTRIBUTING.md');
  for (const heading of ['## Branches', '## Commits', '## Tests', '## RFC process', '## Versions and releases']) {
    assert.match(contributing, new RegExp(heading));
  }
  assert.match(contributing, /14 days/);
  const rfc = read(contractsRoot, 'rfc/0000-template.md');
  for (const heading of [
    '## Summary',
    '## Motivation',
    '## Detailed design',
    '## Breaking change',
    '## Migration notes',
    '## Alternatives',
    '## Discussion period',
  ]) {
    assert.match(rfc, new RegExp(heading));
  }
  const changelog = read(contractsRoot, 'CHANGELOG.md');
  assert.match(changelog, /## Unreleased/);
  assert.match(changelog, /### Migration notes/);
  const readme = read(contractsRoot, 'README.md');
  assert.match(readme, /About the name/);
});

test('two-branch model: current branch is active-dev', {
  skip: process.env.CI ? 'not run: CI checkout may use a detached head' : false,
}, () => {
  const result = spawnSync('git', ['branch', '--show-current'], { cwd: monorepoRoot, encoding: 'utf8' });
  if (result.status !== 0) {
    test.skip('not run: git unavailable');
    return;
  }
  assert.equal(result.stdout.trim(), 'active-dev');
});
