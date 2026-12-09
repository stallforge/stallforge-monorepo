import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareVersion } from '../src/entries/prepare.mjs';
import { defaultRunners } from '../src/runners.mjs';
import { rmTree, tempDir } from './helpers.mjs';
import { createPluginRepo, pointerFor } from './plugin-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// In this workspace the author tooling is linked from sibling folders, so the readable tool folder is the workspace root.
export const TOOLS_ROOT = fs.realpathSync(path.resolve(here, '../../..'));

/** Prepares the fixture plugin the way the registry does and returns the source tree and the entry. */
export async function prepared(options) {
  const fixture = await createPluginRepo(options);
  const work = tempDir('rebuild-work-');
  const result = await prepareVersion({
    pointer: pointerFor(fixture),
    version: '0.1.0',
    workDir: work,
    runners: fixture.runners,
    now: new Date('2027-01-03T00:00:00.000Z'),
  });
  assert.equal(result.ok, true, (result.problems ?? []).join('\n'));
  return {
    fixture,
    work,
    entry: result.entry,
    item: {
      name: fixture.name,
      version: '0.1.0',
      sourceDir: result.sourceDir,
      expected_sha256: result.entry.bundle.sha256,
    },
    dispose() {
      fixture.dispose();
      rmTree(work);
    },
  };
}

/** A stand-in child that writes the bundle folder it was told to and prints what the test says. */
export function fakeNode({ probes, envKeys = 0, lie, code = 0, stderr = '', tamper = false, noFolder = false }) {
  return {
    node: async (args, options) => {
      const real = await defaultRunners.node(args, options);
      const rows = real.stdout.split('\n').filter((line) => line.startsWith('{'));
      const report = JSON.parse(rows[0]);
      const done = JSON.parse(rows[1]);
      const scratch = args[args.length - 1];
      if (tamper) fs.appendFileSync(path.join(scratch, done.folder, 'index.mjs'), '//x');
      if (noFolder) fs.rmSync(path.join(scratch, done.folder), { recursive: true });
      const lines = [
        JSON.stringify({ probes: probes ?? report.probes, env_keys: envKeys }),
        JSON.stringify({ folder: done.folder, sha256: lie ?? done.sha256 }),
      ];
      return { code, stdout: `${lines.join('\n')}\n`, stderr };
    },
  };
}
