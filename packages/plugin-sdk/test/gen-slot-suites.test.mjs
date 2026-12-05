import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import slots from '#contracts/slots.json' with { type: 'json' };
import { defineSuite } from '../src/slot-suite.mjs';
import { fileProblems, suiteProblems } from '../tools/gen-slot-suites.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const names = slots.slots.map((slot) => slot.name);
const found = (problems, text) =>
  assert.ok(
    problems.some((item) => item.includes(text)),
    `"${text}" in ${JSON.stringify(problems)}`,
  );

test('the real tree has no problem and the command line check agrees', async () => {
  assert.deepEqual(fileProblems(names.map((name) => `${name}.suite.mjs`)), []);
  assert.deepEqual(await suiteProblems(), []);
  const run = spawnSync('node', ['tools/gen-slot-suites.mjs', '--check'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
});

test('negative control: a missing or an extra suite file is found', () => {
  const present = names.map((name) => `${name}.suite.mjs`);
  found(fileProblems(present.filter((name) => name !== 'cache.suite.mjs')), 'cache.suite.mjs: missing');
  found(fileProblems([...present, 'ghost.suite.mjs']), 'ghost.suite.mjs: not in the registry');
});

test('negative control: no shape, no plugin cases, no reference plugin and a failing reference plugin are each found', async () => {
  const suiteOf = (change) => (name) => change(defineSuite(name));
  const one = { names: ['cache'] };
  found(
    await suiteProblems({
      ...one,
      suiteOf: suiteOf((suite) => ({ ...suite, shape: null, handlers: null, cases: [] })),
    }),
    'cache: shape pending',
  );
  found(
    await suiteProblems({ ...one, suiteOf: suiteOf((suite) => ({ ...suite, cases: [] })) }),
    'cache: the suite has no plugin cases',
  );
  found(
    await suiteProblems({ ...one, dirOf: () => path.join(root, 'fixtures/slots/nowhere') }),
    'cache: no reference plugin',
  );
  found(
    await suiteProblems({ ...one, dirOf: () => path.join(root, 'fixtures/slots/queue') }),
    'cache: claims-the-slot fail',
  );
});
