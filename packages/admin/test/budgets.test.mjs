import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkAll, closure, deriveBudgets, measureAll, pageFolders, withMargin } from '../tools/budgets.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('a budget is the measurement plus 10 percent rounded up to the next kilobyte', () => {
  assert.equal(withMargin(1000), 2048);
  assert.equal(withMargin(10_000), 11_264);
  assert.equal(withMargin(10_240), 11_264);
  assert.equal(withMargin(0), 0);
});

function fakeBuild() {
  const dist = mkdtempSync(join(tmpdir(), 'dist-'));
  const write = (rel, text) => {
    mkdirSync(dirname(join(dist, rel)), { recursive: true });
    writeFileSync(join(dist, rel), text);
  };
  // 40 repeated words compress, so use varied text to get stable, different sizes.
  const blob = (n, seed) => Array.from({ length: n }, (_, i) => `${seed}${(i * 7919) % 997}`).join(' ');
  write('assets/main.js', blob(400, 'm'));
  write('assets/main.css', blob(100, 'c'));
  write('assets/shared.js', blob(200, 's'));
  write('assets/users.js', blob(300, 'u'));
  write('assets/security.js', blob(250, 'x'));
  write('assets/qr.js', blob(500, 'q'));
  write('vendor/react.js', blob(300, 'r'));
  write(
    '.vite/manifest.json',
    JSON.stringify({
      'index.html': { file: 'assets/main.js', isEntry: true, css: ['assets/main.css'], imports: ['shared.js'] },
      'shared.js': { file: 'assets/shared.js' },
      'src/pages/users/page.tsx': { file: 'assets/users.js', isDynamicEntry: true, imports: ['shared.js'] },
      'src/pages/security/page.tsx': {
        file: 'assets/security.js',
        isDynamicEntry: true,
        dynamicImports: ['src/pages/security/qr.ts'],
      },
      'src/pages/security/qr.ts': { file: 'assets/qr.js', isDynamicEntry: true },
    }),
  );
  return dist;
}
const folders = [
  { id: 'users', folder: 'users' },
  { id: 'security', folder: 'security' },
];

test('the initial load, each page and each heavy part get their own line; shared chunks count once, in the initial load', () => {
  const measured = measureAll(fakeBuild(), folders);
  assert.deepEqual(Object.keys(measured).sort(), [
    'initial_css_gzip',
    'initial_js_gzip',
    'kit_vendor_gzip',
    'module_cap_bytes',
    'page:security',
    'page:users',
    'part:src/pages/security/qr.ts',
  ]);
  assert.ok(measured.initial_js_gzip > 0 && measured['page:users'] > 0 && measured.kit_vendor_gzip > 0);
  assert.equal(measured.module_cap_bytes, 262144);
  const manifest = JSON.parse(readFileSync(join(fakeBuild(), '.vite/manifest.json'), 'utf8'));
  assert.deepEqual([...closure(manifest, 'src/pages/users/page.tsx')].sort(), ['assets/shared.js', 'assets/users.js']);
});

test('check passes at the derived budgets and fails on an overrun, a missing page budget and a stale key', () => {
  const measured = measureAll(fakeBuild(), folders);
  const budgets = deriveBudgets(measured);
  assert.deepEqual(checkAll(measured, budgets), []);
  assert.match(
    checkAll({ ...measured, 'page:users': budgets['page:users'] + 1 }, budgets)[0],
    /page:users: .* is over the budget/,
  );
  const { 'page:users': _gone, ...withoutPage } = budgets;
  assert.match(checkAll(measured, withoutPage)[0], /page:users: no budget/);
  assert.match(checkAll(measured, { ...budgets, 'page:old': 1 })[0], /page:old: budget has no matching chunk/);
  assert.match(checkAll(measured, { ...budgets, module_cap_bytes: 1 })[0], /module_cap_bytes/);
});

test('the real build is within budget and has a budget for every page id in the registry [HEAD=absent; EXPECT=every id]', async () => {
  const dist = join(root, 'dist');
  assert.ok(existsSync(dist), 'run the admin build script first');
  const registered = await pageFolders();
  const budgets = JSON.parse(readFileSync(join(root, 'budgets.json'), 'utf8'));
  for (const { id } of registered)
    assert.ok(budgets[`page:${id}`] !== undefined, `budgets.json has no page:${id} line`);
  assert.deepEqual(checkAll(measureAll(dist, registered), budgets), []);
});
