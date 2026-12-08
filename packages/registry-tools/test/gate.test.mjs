import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { prepareVersion } from '../src/entries/prepare.mjs';
import { runGate } from '../src/gate/gate.mjs';
import { formatGateText } from '../src/gate/report.mjs';
import { run } from '../src/main.mjs';
import { defaultRunners } from '../src/runners.mjs';
import { rmTree, tempDir, writeJson } from './helpers.mjs';
import { createPluginRepo, pointerFor } from './plugin-fixture.mjs';

test('passing gate report has ten check lines', async () => {
  const fixture = await createPluginRepo({ name: 'report-demo' });
  const work = tempDir('registry-gate-');
  try {
    const pointer = pointerFor(fixture);
    const prepared = await prepareVersion({
      pointer,
      version: '0.1.0',
      workDir: work,
      runners: fixture.runners,
      now: new Date('2027-01-03T00:00:00.000Z'),
    });
    assert.equal(prepared.ok, true, (prepared.problems ?? []).join('\n'));
    const gate = await runGate({
      pointer,
      version: '0.1.0',
      sourceDir: prepared.sourceDir,
      bundleDir: prepared.bundleDir,
      entry: prepared.entry,
      runners: {
        ...fixture.runners,
        npm: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      },
      checkResult: prepared.checkResult,
    });
    assert.equal(gate.ok, true);
    assert.equal(gate.checks.length, 10);
    const text = formatGateText(gate);
    const checkLines = text.split('\n').filter((line) => /^(pass|fail|skip) /.test(line));
    assert.equal(checkLines.length, 10);
  } finally {
    rmTree(work);
    fixture.dispose();
  }
});

test('gate run-all reports good and unused-capability failures and exits non-zero', async () => {
  const good = await createPluginRepo({ name: 'batch-good' });
  const bad = await createPluginRepo({
    name: 'batch-bad',
    mutate: (project) => {
      const file = path.join(project, 'plugin.json');
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      manifest.capabilities = [...manifest.capabilities, 'network:fetch'];
      fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    },
  });
  const entries = tempDir('registry-gate-entries-');
  const work = tempDir('registry-gate-work-');
  try {
    writeJson(path.join(entries, 'batch-good.json'), pointerFor(good));
    writeJson(path.join(entries, 'batch-bad.json'), pointerFor(bad));
    const runners = {
      git: async (args, options) => {
        const mapped = args.map((arg) => {
          if (arg === good.repository) return good.repoDir;
          if (arg === bad.repository) return bad.repoDir;
          return arg;
        });
        return defaultRunners.git(mapped, options);
      },
      npm: async () => ({ code: 0, stdout: '{}', stderr: '' }),
    };
    const result = await run(['gate', 'run-all', '--entries', entries, '--work', work], {
      capture: true,
      runners,
      now: new Date('2027-01-03T00:00:00.000Z'),
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /batch-good@0.1.0: gate passed/);
    assert.match(result.out, /batch-bad@0.1.0:/);
    assert.match(result.out, /capabilities/);
  } finally {
    rmTree(entries);
    rmTree(work);
    good.dispose();
    bad.dispose();
  }
});
