// The image carries the built admin where the static handler looks by default, and nothing from the test tooling.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
// VERIFY: the static handler plan exports the default folder name from the file that resolves `adminDir`; if it only
// writes `admin` inline, export this constant there and use it in both places.
import { DEFAULT_ADMIN_FOLDER } from '../src/admin-api/static-dir.mjs';
import { buildContext } from '../tools/image-context.mjs';

const runtimeRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = join(runtimeRoot, '../..');
const TOOLING = ['@playwright/test', 'playwright', 'playwright-core', 'axe-core', '@axe-core/playwright'];

const dockerfile = () => readFileSync(join(runtimeRoot, 'Dockerfile'), 'utf8').replaceAll('\\\n', ' ');

test('the Dockerfile moves the built admin to the folder the static handler serves by default', () => {
  const text = dockerfile();
  const workdir = /^WORKDIR\s+(\S+)\s*$/m.exec(
    text
      .split('\n')
      .slice(text.split('\n').findLastIndex((l) => l.startsWith('FROM')))
      .join('\n'),
  );
  assert.ok(workdir, 'the final stage sets WORKDIR');
  const move = /mv\s+(\/srv\/packages\/admin\/dist)\s+(\S+)/.exec(text);
  assert.ok(move, 'a line moves packages/admin/dist');
  assert.equal(move[2], path.posix.join('/srv/packages/runtime', DEFAULT_ADMIN_FOLDER));
  assert.equal(
    path.posix.join(workdir[1], DEFAULT_ADMIN_FOLDER),
    move[2],
    'the final WORKDIR is the runtime root the handler resolves from',
  );
});

test('the build fails when the admin was not built, and the admin sources are removed after the move', () => {
  const text = dockerfile();
  assert.match(text, /test -f \/srv\/packages\/admin\/dist\/index\.html\s+&&\s+mv /);
  assert.match(text, /&&\s+rm -rf \/srv\/packages\/admin\b/);
});

test('every npm install in the Dockerfile leaves out development dependencies', () => {
  const installs = dockerfile()
    .split('\n')
    .filter((l) => /\bnpm (ci|install)\b/.test(l));
  assert.ok(installs.length > 0);
  for (const line of installs) assert.match(line, /--omit=dev/, line);
});

test('the image context keeps the built admin and drops test folders and installed packages', () => {
  const root = mkdtempSync(join(tmpdir(), 'image-seed-'));
  const put = (rel, text = '') => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put('package.json', JSON.stringify({ workspaces: ['packages/*'] }));
  put('package-lock.json', '{}');
  put('packages/runtime/package.json', '{"name":"@fixture/runtime"}');
  put('packages/runtime/Dockerfile', 'FROM scratch\n');
  put('packages/admin/package.json', '{"name":"@fixture/admin"}');
  put('packages/admin/dist/index.html', '<!doctype html>');
  put('packages/admin/src/main.tsx');
  put('packages/admin/test/browser/csp-and-boot.spec.ts');
  put('packages/admin/node_modules/playwright/package.json', '{}');
  put('packages/admin/node_modules/@axe-core/playwright/package.json', '{}');
  const out = mkdtempSync(join(tmpdir(), 'image-out-'));
  buildContext({ root: join(root, 'packages/runtime'), out });
  assert.ok(existsSync(join(out, 'packages/admin/dist/index.html')), 'the built admin is in the context');
  assert.equal(existsSync(join(out, 'packages/admin/test')), false, 'test/browser is not in the context');
  assert.equal(
    existsSync(join(out, 'packages/admin/node_modules')),
    false,
    'installed packages are not in the context',
  );
});

test('the browser tooling is absent from the runtime production dependency closure', () => {
  const runtimeName = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8')).name;
  const result = spawnSync(
    'npm',
    ['ls', ...TOOLING.filter((n) => n !== 'playwright-core'), '--omit=dev', '--all', '--json', '-w', runtimeName],
    { cwd: monorepoRoot, encoding: 'utf8' },
  );
  assert.ok(result.status === 0 || result.status === 1, `unexpected npm ls status ${result.status}`);
  const blob = result.stdout || '{}';
  for (const name of TOOLING)
    assert.equal(blob.includes(`"${name}"`), false, `${name} must not appear in the production closure`);
});
