import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkKeys, checkTree, scanHardcoded, scanKeys } from '../tools/check-i18n.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools/check-i18n.mjs');
const dirs = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-check-'));
  dirs.push(dir);
  return dir;
}

test('scanKeys finds static t and labelKey literals', () => {
  const { used } = scanKeys(`
    t('generic.hello');
    t("generic.bye");
    t(\`generic.third\`);
    const x = { labelKey: 'plugins.install', titleKey: "plugins.title" };
  `);
  assert.deepEqual(used, ['generic.bye', 'generic.hello', 'generic.third', 'plugins.install', 'plugins.title']);
});

test('scanKeys warns on dynamic keys without a marker', () => {
  const { warnings } = scanKeys(`t(keyName);`);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].allowed, false);
});

test('scanKeys allows dynamic keys with the marker comment', () => {
  const { warnings } = scanKeys(`t(keyName); // i18n-dynamic: plugins.`);
  assert.equal(warnings[0].allowed, true);
  assert.equal(warnings[0].prefix, 'plugins.');
});

test('checkKeys fails when a used key is missing from English', () => {
  const result = checkKeys({
    used: ['missing.key'],
    english: { 'generic.hello': 'Hello' },
    copyMapKeys: new Set(['generic.hello']),
  });
  assert.ok(result.failures.some((item) => item.kind === 'missing_english' && item.key === 'missing.key'));
});

test('checkKeys fails when an English key is unmapped and not ui.', () => {
  const result = checkKeys({
    used: [],
    english: { 'generic.hello': 'Hello', 'ui.save': 'Save' },
    copyMapKeys: new Set(),
  });
  assert.ok(result.failures.some((item) => item.kind === 'unmapped_english' && item.key === 'generic.hello'));
  assert.equal(
    result.failures.some((item) => item.key === 'ui.save'),
    false,
  );
});

test('checkKeys reports unused English keys without failing on them alone', () => {
  const result = checkKeys({
    used: [],
    english: { 'generic.hello': 'Hello' },
    copyMapKeys: new Set(['generic.hello']),
  });
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.unused, ['generic.hello']);
});

test('scanHardcoded flags JSX text with letters', () => {
  const findings = scanHardcoded(`<p>Hello</p>`, { file: 'src/pages/x.tsx' });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].text, 'Hello');
});

test('scanHardcoded flags aria-label string literals', () => {
  const findings = scanHardcoded(`<button aria-label="Close dialog" />`, { file: 'src/pages/x.tsx' });
  assert.ok(findings.some((item) => item.text === 'Close dialog'));
});

test('scanHardcoded skips the kit directory', () => {
  const findings = scanHardcoded(`<p>Hello</p>`, { file: 'src/kit/button.tsx' });
  assert.deepEqual(findings, []);
});

test('scanHardcoded honors an allow entry with a reason', () => {
  const findings = scanHardcoded(`<p>Hello</p>`, {
    file: 'src/app.tsx',
    allow: [{ file: 'src/app.tsx', reason: 'replaced by the shell plan' }],
  });
  assert.deepEqual(findings, []);
});

test('allow list rejects an entry without a reason', () => {
  const dir = scratch();
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'locales/en'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'locales/copy-map'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'locales/en/common.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'locales/copy-map/core.json'), '{"count":0,"map":{}}\n');
  fs.writeFileSync(path.join(dir, 'locales/hardcoded-allow.json'), '[{"file":"src/app.tsx"}]\n');
  assert.throws(() => checkTree({ srcDir: path.join(dir, 'src'), localesDir: path.join(dir, 'locales') }), /reason/);
});

test('CLI over the real admin src tree exits 0', () => {
  const result = spawnSync(process.execPath, [tool, root], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
