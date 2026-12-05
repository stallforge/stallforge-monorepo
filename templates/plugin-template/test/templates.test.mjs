import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  COMMON,
  listTemplates,
  outputName,
  PLACEHOLDERS,
  renderTemplate,
  TEMPLATES_ROOT,
  templateFiles,
} from '../src/index.mjs';

const VALUES = Object.fromEntries(PLACEHOLDERS.map((key) => [key, `value-${key.toLowerCase()}`]));

test('the template folders are listed and the shared folder is not', () => {
  assert.deepEqual(listTemplates(), ['example', 'payment']);
  assert.ok(fs.statSync(path.join(TEMPLATES_ROOT, COMMON)).isDirectory());
});

test('file names lose the tpl suffix and gitignore gains its dot', () => {
  assert.equal(outputName('src/index.ts.tpl'), 'src/index.ts');
  assert.equal(outputName('gitignore.tpl'), '.gitignore');
  assert.equal(outputName('test/manifest.test.ts.tpl'), 'test/manifest.test.ts');
});

test('renderTemplate fills known placeholders and refuses unknown or missing ones', () => {
  assert.equal(renderTemplate('a __PLUGIN_NAME__ b __PLUGIN_NAME__', { ...VALUES, PLUGIN_NAME: 'x' }), 'a x b x');
  assert.throws(() => renderTemplate('__NOT_DECLARED__', VALUES), /unknown placeholder __NOT_DECLARED__/);
  assert.throws(() => renderTemplate('__LICENSE__', {}), /no value for placeholder __LICENSE__/);
});

test('every file of every template renders with the declared placeholders only', () => {
  for (const name of listTemplates()) {
    for (const file of templateFiles(name))
      assert.doesNotMatch(renderTemplate(file.text, VALUES), /__[A-Z][A-Z_]*[A-Z]__/, `${name}/${file.path}`);
  }
});

test('the example template carries the expected files and a manifest that names the plugin', () => {
  const files = templateFiles('example');
  const paths = files.map((file) => file.path);
  for (const expected of [
    '.gitignore',
    'README.md',
    'package.json',
    'plugin.json',
    'src/index.ts',
    'test/manifest.test.ts',
    'test/plugin.test.ts',
    'tsconfig.json',
  ]) {
    assert.ok(paths.includes(expected), expected);
  }
  const manifest = JSON.parse(renderTemplate(files.find((file) => file.path === 'plugin.json').text, VALUES));
  assert.equal(manifest.name, 'value-plugin_name');
  assert.equal(manifest.entry, 'src/index.ts');
  assert.deepEqual(manifest.capabilities, ['events:emit']);
});

test('no template file carries a bundler setting: the build lives in the command line tool', () => {
  for (const name of listTemplates()) {
    for (const file of templateFiles(name))
      assert.doesNotMatch(file.text, /rolldown|esbuild|webpack|rollup/i, `${name}/${file.path}`);
  }
});

test('plugin source in a template imports types only from the SDK and has no relative import', () => {
  for (const name of listTemplates()) {
    const source = templateFiles(name).find((file) => file.path === 'src/index.ts');
    assert.ok(source, `${name} has src/index.ts`);
    for (const line of source.text.split('\n')) {
      if (/from '__SDK_PACKAGE__/.test(line)) assert.match(line, /^import type /, `${name}: ${line}`);
      assert.doesNotMatch(line, /from '\.{1,2}\//, `${name}: ${line}`);
    }
  }
});
