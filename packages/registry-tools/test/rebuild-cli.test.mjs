import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseArgs, run } from '../src/main.mjs';
import { rmTree, tempDir, writeJson } from './helpers.mjs';
import { prepared, TOOLS_ROOT } from './rebuild-helpers.mjs';

const HASH = 'a'.repeat(64);

function planFolder(items) {
  const dir = tempDir('rebuild-cli-');
  writeJson(path.join(dir, 'rebuild-plan.json'), { format: 1, items });
  return dir;
}

test('the usage text lists both rebuild verbs', async () => {
  const result = await run(['help'], { capture: true });
  assert.match(result.out, /rebuild fetch\s+--entries <dir> --prepared <dir> --out <dir>/);
  assert.match(result.out, /rebuild run\s+--plan <file> --out <dir>.*--require-os-isolation/);
});

test('the OS isolation flag is accepted for rebuild run and refused everywhere else', () => {
  const parsed = parseArgs(['rebuild', 'run', '--plan', 'p', '--require-os-isolation', '--out', 'o']);
  assert.deepEqual(parsed.flags, { plan: 'p', out: 'o', 'require-os-isolation': 'true' });
  assert.throws(() => parseArgs(['gate', 'run', '--require-os-isolation', 'x']), /only belongs to rebuild run/);
  assert.throws(() => parseArgs(['rebuild', 'fetch', '--require-os-isolation']), /only belongs to rebuild run/);
});

test('rebuild verbs without their flags are usage errors', async () => {
  assert.equal((await run(['rebuild', 'run', '--out', 'x'], { capture: true })).code, 2);
  assert.equal((await run(['rebuild', 'fetch', '--entries', 'x'], { capture: true })).code, 2);
});

test('a missing plan file is a plain refusal with exit 1', async () => {
  const out = tempDir('rebuild-cli-out-');
  try {
    const result = await run(['rebuild', 'run', '--plan', path.join(out, 'none.json'), '--out', out], {
      capture: true,
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /cannot read the rebuild plan/);
  } finally {
    rmTree(out);
  }
});

test('a plan that is not valid is refused with exit 1', async () => {
  const dir = tempDir('rebuild-cli-');
  try {
    fs.writeFileSync(path.join(dir, 'rebuild-plan.json'), 'not json');
    const bad = await run(['rebuild', 'run', '--plan', path.join(dir, 'rebuild-plan.json'), '--out', dir], {
      capture: true,
    });
    assert.equal(bad.code, 1);
    assert.match(bad.err, /not valid JSON/);
    writeJson(path.join(dir, 'rebuild-plan.json'), { format: 1, items: [{ name: 'Bad Name' }] });
    const shape = await run(['rebuild', 'run', '--plan', path.join(dir, 'rebuild-plan.json'), '--out', dir], {
      capture: true,
    });
    assert.equal(shape.code, 1);
    assert.match(shape.err, /item 0/);
  } finally {
    rmTree(dir);
  }
});

test('a source folder outside the plan folder is refused, by path and by symbolic link', async () => {
  const outside = tempDir('rebuild-cli-outside-');
  const dir = planFolder([{ name: 'alpha', version: '1.0.0', sourceDir: '../escape', expected_sha256: HASH }]);
  try {
    const byPath = await run(['rebuild', 'run', '--plan', path.join(dir, 'rebuild-plan.json'), '--out', dir], {
      capture: true,
    });
    assert.equal(byPath.code, 1);
    assert.match(byPath.err, /leaves the plan folder/);

    fs.symlinkSync(outside, path.join(dir, 'linked'), 'dir');
    writeJson(path.join(dir, 'rebuild-plan.json'), {
      format: 1,
      items: [{ name: 'alpha', version: '1.0.0', sourceDir: 'linked', expected_sha256: HASH }],
    });
    const bySymlink = await run(['rebuild', 'run', '--plan', path.join(dir, 'rebuild-plan.json'), '--out', dir], {
      capture: true,
    });
    assert.equal(bySymlink.code, 1);
    assert.match(bySymlink.err, /leaves the plan folder/);
  } finally {
    rmTree(dir);
    rmTree(outside);
  }
});

test('an empty plan exits 0 with nothing to rebuild', async () => {
  const dir = planFolder([]);
  try {
    const result = await run(['rebuild', 'run', '--plan', path.join(dir, 'rebuild-plan.json'), '--out', dir], {
      capture: true,
    });
    assert.equal(result.code, 0);
    assert.equal(result.out, 'nothing to rebuild');
  } finally {
    rmTree(dir);
  }
});

test('rebuild run with the flag fails before any build when the probe finds a connection', async () => {
  const dir = planFolder([]);
  const src = path.join(dir, 'alpha');
  fs.mkdirSync(src);
  writeJson(path.join(dir, 'rebuild-plan.json'), {
    format: 1,
    items: [{ name: 'alpha', version: '1.0.0', sourceDir: 'alpha', expected_sha256: HASH }],
  });
  try {
    const result = await run(
      ['rebuild', 'run', '--plan', path.join(dir, 'rebuild-plan.json'), '--out', dir, '--require-os-isolation'],
      { capture: true, osProbe: async () => ({ reachable: ['8.8.8.8:443'], blocked: [] }) },
    );
    assert.equal(result.code, 1);
    assert.match(result.out, /^fail isolation_failed - - /m);
  } finally {
    rmTree(dir);
  }
});

test('rebuild run through the command line matches a prepared fixture plugin', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-cli-out-');
  try {
    writeJson(path.join(p.work, 'rebuild-plan.json'), {
      format: 1,
      items: [
        {
          name: p.item.name,
          version: p.item.version,
          sourceDir: path.relative(p.work, p.item.sourceDir),
          expected_sha256: p.item.expected_sha256,
        },
      ],
    });
    const result = await run(['rebuild', 'run', '--plan', path.join(p.work, 'rebuild-plan.json'), '--out', out], {
      capture: true,
      toolsRoot: TOOLS_ROOT,
    });
    assert.equal(result.code, 0, `${result.out}\n${result.err}`);
    assert.match(result.out, new RegExp(`^ok ${p.item.name} 0\\.1\\.0 ${p.item.expected_sha256}$`, 'm'));
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('rebuild fetch through the command line writes the plan with injected runners', async () => {
  const root = tempDir('rebuild-cli-fetch-');
  try {
    const commit = 'a'.repeat(40);
    writeJson(path.join(root, 'entries', 'alpha.json'), {
      format: 1,
      name: 'alpha',
      repository: 'https://github.com/acme/alpha',
      versions: [{ version: '1.0.0', tag: 'v1.0.0', commit }],
    });
    writeJson(path.join(root, 'built', 'alpha-1.0.0.entry.json'), {
      name: 'alpha',
      version: '1.0.0',
      source: { repository: 'https://github.com/acme/alpha', tag: 'v1.0.0', commit },
      bundle: { sha256: HASH, bytes: 1 },
    });
    const runners = {
      git: async (args) => ({ code: 0, stdout: args[0] === 'rev-parse' ? `${commit}\n` : '', stderr: '' }),
      npm: async () => ({ code: 0, stdout: '', stderr: '' }),
    };
    const result = await run(
      [
        'rebuild',
        'fetch',
        '--entries',
        path.join(root, 'entries'),
        '--prepared',
        path.join(root, 'built'),
        '--out',
        path.join(root, 'work'),
      ],
      { capture: true, runners },
    );
    assert.equal(result.code, 0, result.out);
    assert.ok(fs.existsSync(path.join(root, 'work', 'rebuild-plan.json')));
  } finally {
    rmTree(root);
  }
});
