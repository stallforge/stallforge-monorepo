import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { findRoutesWithoutPolicy, policyProblem, REGISTRY_FILE, run } from '../tools/check-routes.mjs';

const dirs = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
function rootWith(registry) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-'));
  dirs.push(root);
  if (registry !== null) {
    fs.mkdirSync(path.dirname(path.join(root, REGISTRY_FILE)), { recursive: true });
    fs.writeFileSync(path.join(root, REGISTRY_FILE), registry);
  }
  return root;
}
const sink = () => {
  const lines = { out: [], err: [] };
  return { lines, write: { out: (line) => lines.out.push(line), err: (line) => lines.err.push(line) } };
};
const routes = (policy) => `export const listRoutes = () => [{ method: 'GET', path: '/x', policy: ${policy} }];`;

test('the three policy forms pass; missing, malformed and mixed forms fail', () => {
  for (const policy of [
    { permission: 'orders:read' },
    { permission: 'orders:*' },
    { authenticated: true },
    { public: true, reason: 'health probe for the platform' },
  ]) {
    assert.equal(policyProblem(policy), null, JSON.stringify(policy));
  }
  for (const policy of [
    null,
    undefined,
    {},
    [],
    'x',
    { permission: 'orders' },
    { permission: 'a:b', authenticated: true },
    { authenticated: false },
    { public: true },
    { public: true, reason: 'x' },
  ]) {
    assert.notEqual(policyProblem(policy), null, JSON.stringify(policy));
  }
  assert.deepEqual(findRoutesWithoutPolicy([{ method: 'POST', path: '/b', policy: null }]), [
    { route: 'POST /b', problem: 'no policy' },
  ]);
});

test('without a registry the tool passes as not run unless the registry is required; with one it fails on a route without a policy', async () => {
  const none = rootWith(null);
  const quiet = sink();
  assert.equal(await run({ root: none, ...quiet.write }), 0);
  assert.match(quiet.lines.out[0], /NOT RUN/);
  assert.equal(await run({ root: none, requireRegistry: true, ...sink().write }), 1);
  const bad = sink();
  assert.equal(await run({ root: rootWith(routes('null')), ...bad.write }), 1);
  assert.match(bad.lines.err[0], /GET \/x/);
  assert.equal(await run({ root: rootWith(routes('{ authenticated: true }')), ...sink().write }), 0);
  assert.equal(await run({ root: rootWith('export const other = 1;'), ...sink().write }), 1);
});
