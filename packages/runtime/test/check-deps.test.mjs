import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brand } from '#contracts/brand';
import { checkDependencies, LOCK_ROOT, listRuntimePackages, PKG_ROOT, WORKSPACE_KEY } from '../tools/check-deps.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const entry = (name, version, extra = {}) => ({
  version,
  resolved: `${REGISTRY}${name}/-/${name}-${version}.tgz`,
  integrity: 'sha512-abc',
  ...extra,
});
const rule = (name, version, direct = false, declared = null) => ({ name, version, direct, declared, reason: 'test' });
const allowlist = {
  format: 1,
  internal: ['contracts'],
  installScripts: [],
  packages: [rule('router', '1.0.0', true, '1.0.0'), rule('helper', '2.0.0')],
};
const pkg = { dependencies: { router: '1.0.0' } };
const clean = () => ({
  lockfileVersion: 3,
  packages: {
    '': {},
    'node_modules/router': entry('router', '1.0.0'),
    'node_modules/helper': entry('helper', '2.0.0'),
  },
});
const check = (lock, other = pkg) => checkDependencies({ lock, pkg: other, allowlist });
const withHelper = (extra) => {
  const lock = clean();
  lock.packages['node_modules/helper'] = entry('helper', '2.0.0', extra);
  return lock;
};

test('a tree that matches passes; an extra transitive package fails with its name and path; dev packages are ignored', () => {
  assert.deepEqual(check(clean()), []);
  const extra = clean();
  extra.packages['node_modules/router/node_modules/sneaky'] = entry('sneaky', '9.9.9');
  extra.packages['node_modules/lint-tool'] = entry('lint-tool', '1.0.0', { dev: true });
  const problems = check(extra);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /sneaky@9\.9\.9 \(node_modules\/router\/node_modules\/sneaky\)/);
});

test('version drift, install scripts, foreign sources and missing integrity fail', () => {
  assert.match(check(withHelper({ version: '2.0.1' }))[0], /records 2\.0\.0/);
  assert.match(check(withHelper({ hasInstallScript: true }))[0], /install script/);
  assert.match(check(withHelper({ resolved: 'git+ssh://example.invalid/helper.git' }))[0], /not from the npm registry/);
  assert.match(check(withHelper({ integrity: undefined }))[0], /no integrity hash/);
});

test('direct dependencies, optional dependencies and stale entries are checked', () => {
  const lock = clean();
  assert.match(check(lock, { dependencies: { router: '^1.0.0' } })[0], /declares \^1\.0\.0/);
  assert.match(check(lock, { dependencies: { router: '1.0.0', helper: '2.0.0' } })[0], /does not record as direct/);
  assert.match(check(lock, { dependencies: {} })[0], /recorded as direct but package.json does not list it/);
  assert.match(
    check(lock, { dependencies: { router: '1.0.0' }, optionalDependencies: { x: '1.0.0' } })[0],
    /optionalDependencies/,
  );
  delete lock.packages['node_modules/helper'];
  assert.match(check(lock)[0], /helper is not in the dependency tree/);
});

test('sibling packages under the brand scope pass, linked or installed', () => {
  const lock = clean();
  lock.packages[`node_modules/${brand.packageScope}/contracts`] = { resolved: '../contracts', link: true };
  lock.packages['../contracts'] = { name: `${brand.packageScope}/contracts`, version: '0.1.0' };
  assert.deepEqual(check(lock), []);
  assert.equal(listRuntimePackages(lock).length, 4);
});

test('the real tree passes and shows the four transitive packages of the schema validator', () => {
  const readPkg = (file) => JSON.parse(fs.readFileSync(path.join(PKG_ROOT, file), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(LOCK_ROOT, 'package-lock.json'), 'utf8'));
  assert.deepEqual(
    checkDependencies({
      lock,
      pkg: readPkg('package.json'),
      allowlist: readPkg('dependency-allowlist.json'),
      workspaceKey: WORKSPACE_KEY,
    }),
    [],
  );
  const found = new Set(listRuntimePackages(lock, { workspaceKey: WORKSPACE_KEY }).map((item) => item.name));
  for (const name of [
    'hono',
    '@hono/node-server',
    'ajv',
    '@opentelemetry/api',
    'fast-deep-equal',
    'fast-uri',
    'json-schema-traverse',
    'require-from-string',
  ]) {
    assert.ok(found.has(name), name);
  }
});
