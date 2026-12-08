import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseIndex } from '#contracts/src/registry/index-format.mjs';
import { parsePointer } from '../src/entries/pointer.mjs';
import { prepareAll, prepareVersion } from '../src/entries/prepare.mjs';
import { runGate } from '../src/gate/gate.mjs';
import { defaultRunners } from '../src/runners.mjs';
import { rmTree, tempDir, writeJson } from './helpers.mjs';
import { createPluginRepo, onePluginIndex, pointerFor, writeLicense, writeLockfile } from './plugin-fixture.mjs';

test('parsePointer accepts a closed pointer and refuses unsafe paths', () => {
  const good = parsePointer(
    Buffer.from(
      JSON.stringify({
        format: 1,
        name: 'gate-demo',
        repository: 'https://github.com/acme/gate-demo',
        versions: [{ version: '0.1.0', tag: 'v0.1.0', commit: 'a'.repeat(40) }],
      }),
    ),
  );
  assert.equal(good.ok, true);
  const bad = parsePointer(
    Buffer.from(
      JSON.stringify({
        format: 1,
        name: 'gate-demo',
        repository: 'https://github.com/acme/gate-demo',
        versions: [{ version: '0.1.0', tag: 'v0.1.0', commit: 'a'.repeat(40), path: '../x' }],
      }),
    ),
  );
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join('\n'), /\.\./);
});

test('prepareVersion and runGate pass on a fixture plugin', async () => {
  const fixture = await createPluginRepo();
  const work = tempDir('registry-prepare-');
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
    assert.ok(prepared.bundleDir);
    assert.ok(fs.existsSync(path.join(prepared.bundleDir, 'index.mjs')));
    assert.ok(prepared.entry);
    assert.equal(prepared.entry.name, fixture.name);
    assert.equal(prepared.entry.source.commit, fixture.commit);

    const index = onePluginIndex(prepared.entry);
    const parsed = parseIndex(Buffer.from(`${JSON.stringify(index)}\n`, 'utf8'));
    assert.equal(parsed.ok, true, (parsed.errors ?? []).join('\n'));

    const gate = await runGate({
      pointer,
      version: '0.1.0',
      sourceDir: prepared.sourceDir,
      bundleDir: prepared.bundleDir,
      entry: prepared.entry,
      previousIndex: null,
      runners: {
        ...fixture.runners,
        npm: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      },
      checkResult: prepared.checkResult,
    });
    assert.equal(gate.ok, true, gate.checks.map((c) => `${c.status} ${c.id}: ${c.message}`).join('\n'));
    assert.equal(gate.checks.length, 10);
    assert.deepEqual(
      gate.checks.map((c) => c.id),
      [
        'source-pin',
        'manifest',
        'build-twice',
        'capabilities',
        'imports',
        'license',
        'dependency-audit',
        'slot-suites',
        'file-policy',
        'version-immutable',
      ],
    );
  } finally {
    rmTree(work);
    fixture.dispose();
  }
});

test('real git runner is available or the check is skipped', async () => {
  const probe = await defaultRunners.git(['--version'], { cwd: process.cwd() });
  if (probe.code !== 0) {
    console.log('skip: git is not available on PATH');
    return;
  }
  assert.match(probe.stdout, /git version/);
});

test('prepare-all reports a good and a failing pointer and exits non-zero', async () => {
  const good = await createPluginRepo({ name: 'good-plug' });
  const bad = await createPluginRepo({
    name: 'bad-plug',
    mutate: (project) => {
      const file = path.join(project, 'plugin.json');
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      manifest.capabilities = [...manifest.capabilities, 'network:fetch'];
      fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
      writeLicense(project);
      writeLockfile(project);
    },
  });
  const entries = tempDir('registry-entries-');
  const work = tempDir('registry-work-all-');
  const out = tempDir('registry-out-all-');
  try {
    writeJson(path.join(entries, 'good-plug.json'), pointerFor(good));
    writeJson(path.join(entries, 'bad-plug.json'), pointerFor(bad));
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
    const result = await prepareAll({
      entriesDir: entries,
      workDir: work,
      outDir: out,
      runners,
      now: new Date('2027-01-03T00:00:00.000Z'),
    });
    // bad-plug still prepares (unused capability is a gate failure, not a prepare failure)
    // Force prepare failure by using a missing version on a third case via mutate pointer
    assert.ok(result.lines.some((line) => line.includes('good-plug@0.1.0: prepared')));
    assert.ok(result.lines.some((line) => line.includes('bad-plug@0.1.0: prepared')));

    // Batch with one prepare failure: pointer to a missing commit version
    const broken = pointerFor(good, [{ version: '9.9.9', tag: 'v9.9.9', commit: 'c'.repeat(40) }]);
    writeJson(path.join(entries, 'broken-plug.json'), {
      ...broken,
      name: 'broken-plug',
      // keep repository mapped to good so fetch fails on missing commit
    });
    // Rename pointer name mismatches plugin - prepare fails
    const result2 = await prepareAll({
      entriesDir: entries,
      workDir: work,
      outDir: out,
      runners,
      now: new Date('2027-01-03T00:00:00.000Z'),
    });
    assert.equal(result2.code, 1);
    assert.ok(result2.lines.some((line) => /failed/.test(line)));
  } finally {
    rmTree(entries);
    rmTree(work);
    rmTree(out);
    good.dispose();
    bad.dispose();
  }
});
