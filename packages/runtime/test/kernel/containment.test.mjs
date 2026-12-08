// Trust and scan refusals through the real kernel: internals imports never run, unreviewed and unofficial database plugins stay out.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHILD_PROCESS_MIN, compareVersions } from '../../src/runtime/node-policy.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entries } from './helpers.mjs';

const probe = (name) => `globalThis.__reached = [...(globalThis.__reached ?? []), '${name}'];\n`;
const entry = (name, source, manifest = {}, trust) => ({
  name,
  trust,
  manifest: { type: 'example', capabilities: [], ...manifest },
  source: `${source}export const handlers = {};\nexport default { async activate() {}, async dispose() {} };\n`,
});

test('a plugin that imports runtime internals or a forbidden module is refused before any of its code runs', async (t) => {
  delete globalThis.__reached;
  const h = await bootMixed(t, {
    image: [
      entry('uses-fs', `import fs from 'node:fs';\n${probe('uses-fs')}`),
      entry('uses-core', `import core from '../../src/kernel/assemble.mjs';\n${probe('uses-core')}`),
      entry('uses-bare', `import lodash from 'lodash';\n${probe('uses-bare')}`),
      entry('clean', probe('clean')),
    ],
  });
  const core = h.kernel.loader.core;
  for (const name of ['uses-fs', 'uses-core', 'uses-bare']) {
    assert.equal(core.get(name).state, 'refused', name);
    assert.equal(core.get(name).code, 'precondition_failed', name);
  }
  assert.equal(core.get('clean').state, 'active');
  assert.deepEqual(globalThis.__reached, ['clean']);
  assert.equal((await entries(h.kernel.audit, 'plugin.refuse')).length, 3);
});

test('unreviewed plugins are refused, and a database plugin must be official', async (t) => {
  delete globalThis.__reached;
  const db = (name, trust) =>
    entry(name, probe(name), { type: 'database', slots: [{ slot: 'database', mode: 'exclusive' }] }, trust);
  const h = await bootMixed(t, {
    image: [entry('risky', probe('risky'), {}, 'unreviewed'), db('db-official', 'official')],
    data: [db('db-reviewed', 'reviewed')],
    // Skip the repo image-plugins.json so this probe database is not refused for a missing pin.
    imagePins: null,
  });
  const core = h.kernel.loader.core;
  const unreviewedReason =
    compareVersions(process.versions.node, CHILD_PROCESS_MIN) < 0
      ? 'unreviewed_node_too_old'
      : 'unreviewed_setting_off';
  assert.deepEqual([core.get('risky').state, core.get('risky').reason], ['refused', unreviewedReason]);
  assert.equal(core.get('db-official').state, 'active');
  assert.deepEqual([core.get('db-reviewed').state, core.get('db-reviewed').reason], ['refused', 'trust_unsupported']);
  assert.deepEqual(globalThis.__reached, ['db-official']);
});

test('the containment document states the guardrail, the honest limits and the trust rules', () => {
  const text = fs.readFileSync(fileURLToPath(new URL('../../docs/trust-and-containment.md', import.meta.url)), 'utf8');
  for (const phrase of [
    'guardrail, not a sandbox',
    'only after it ends',
    'official or reviewed',
    'database provider',
    'five consecutive failures',
    'no half-open',
    'restart',
    'in-process',
  ])
    assert.match(text, new RegExp(phrase, 'i'), phrase);
});
