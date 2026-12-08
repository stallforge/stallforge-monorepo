import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brand } from '#contracts/brand';
import { parsePointer } from '../src/entries/pointer.mjs';
import { auditArgs, checkDependencyAudit } from '../src/gate/audit.mjs';
import { checkFilePolicy } from '../src/gate/files.mjs';
import {
  buildTwiceCheck,
  capabilityChecks,
  importsCheck,
  manifestCheck,
  runGate,
  sourcePinCheck,
  versionImmutableCheck,
} from '../src/gate/gate.mjs';
import { checkLicense } from '../src/gate/license.mjs';
import { checkSlotSuites } from '../src/gate/slots.mjs';
import { rmTree, tempDir } from './helpers.mjs';

const HEX40 = 'a'.repeat(40);
const HEX40B = 'b'.repeat(40);
const HEX64 = 'c'.repeat(64);
const HEX64B = 'd'.repeat(64);

function checkResult(overrides = {}) {
  return {
    name: 'demo',
    raw: { name: 'demo', version: '0.1.0' },
    manifest: {
      name: 'demo',
      version: '0.1.0',
      license: 'MIT',
      type: 'example',
      sdk: '^0.4.0',
      capabilities: [],
      network: { domains: [] },
      slots: [],
    },
    errors: [],
    warnings: [],
    bundle: Buffer.from('ok'),
    used: [],
    ...overrides,
  };
}

function pointer(commit = HEX40, tag = 'v0.1.0') {
  return {
    format: 1,
    name: 'demo',
    repository: 'https://github.com/acme/demo',
    versions: [{ version: '0.1.0', tag, commit }],
  };
}

function entry(hash = HEX64) {
  return {
    name: 'demo',
    version: '0.1.0',
    summary: 'demo',
    license: 'MIT',
    type: 'example',
    sdk: '^0.4.0',
    capabilities: [],
    network_domains: [],
    payment_origins: { script: [], frame: [], connect: [] },
    dependencies: [],
    source: { repository: 'https://github.com/acme/demo', tag: 'v0.1.0', commit: HEX40 },
    published_at: '2027-01-03T00:00:00.000Z',
    bundle: { sha256: hash, bytes: 10 },
    manifest: { sha256: HEX64, bytes: 10 },
    files: [{ path: 'index.mjs', sha256: hash, bytes: 10 }],
  };
}

test('manifest fails on schema error and later required checks skip', async () => {
  const result = checkResult({
    manifest: null,
    bundle: null,
    errors: ['demo: /license: missing required field "license"'],
  });
  const check = manifestCheck(result);
  assert.equal(check.status, 'fail');
  assert.match(check.message, /license/);

  const dir = tempDir('gate-manifest-');
  fs.writeFileSync(path.join(dir, 'index.mjs'), 'export default {}\n');
  try {
    const gate = await runGate({
      pointer: pointer(),
      version: '0.1.0',
      sourceDir: dir,
      bundleDir: dir,
      entry: entry(),
      runners: {
        git: async (args) => {
          if (args[0] === 'ls-remote') {
            return { code: 0, stdout: `${HEX40}\trefs/tags/v0.1.0\n`, stderr: '' };
          }
          if (args[0] === 'rev-parse') return { code: 0, stdout: `${HEX40}\n`, stderr: '' };
          return { code: 0, stdout: '', stderr: '' };
        },
        npm: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      },
      checkResult: result,
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.checks.find((c) => c.id === 'build-twice')?.status, 'skip');
    assert.equal(gate.checks.find((c) => c.id === 'capabilities')?.status, 'skip');
    assert.match(gate.checks.find((c) => c.id === 'capabilities')?.message ?? '', /manifest invalid/);
  } finally {
    rmTree(dir);
  }
});

test('build-twice fails when hashes differ', () => {
  const fail = buildTwiceCheck(checkResult(), [HEX64, HEX64B]);
  assert.equal(fail.status, 'fail');
  assert.match(fail.message, new RegExp(HEX64));
  assert.match(fail.message, new RegExp(HEX64B));
  const ok = buildTwiceCheck(checkResult(), [HEX64, HEX64]);
  assert.equal(ok.status, 'pass');
});

test('build-twice fails on rebuild differs error line', () => {
  const check = buildTwiceCheck(
    checkResult({
      errors: [`demo: rebuild differs: clean builds gave ${HEX64} and ${HEX64B}; a bundle must rebuild byte for byte`],
    }),
  );
  assert.equal(check.status, 'fail');
  assert.match(check.message, /rebuild differs/);
});

test('capabilities unused declared fails', () => {
  const [check] = capabilityChecks(
    checkResult({
      warnings: ['demo: unused-capability: plugin.json declares network:fetch but the code never uses it'],
      used: [],
      manifest: { ...checkResult().manifest, capabilities: ['network:fetch'] },
    }),
  );
  assert.equal(check.status, 'fail');
  assert.match(check.message, /unused-capability/);
});

test('capabilities undeclared fails', () => {
  const [check] = capabilityChecks(
    checkResult({
      errors: ['demo: undeclared-capability: the code uses settings:read but plugin.json does not declare it'],
      used: ['settings:read'],
    }),
  );
  assert.equal(check.status, 'fail');
  assert.match(check.message, /undeclared-capability/);
});

test('capabilities exact match passes', () => {
  const [check] = capabilityChecks(checkResult({ used: ['events:emit'] }));
  assert.equal(check.status, 'pass');
});

test('imports fails on forbidden global wording from scan', () => {
  const check = importsCheck(
    checkResult({
      errors: ['demo: index.mjs:1:1 eval: eval is not allowed'],
    }),
  );
  assert.equal(check.status, 'fail');
  assert.match(check.message, /eval/);
});

test('imports fails on forbidden import finding', () => {
  const check = importsCheck(
    checkResult({
      errors: ['demo: index.mjs:1:1 forbidden-import: node:child_process is not allowed'],
    }),
  );
  assert.equal(check.status, 'fail');
  assert.match(check.message, /node:child_process/);
});

test('imports fails on sdk runtime import', () => {
  const check = importsCheck(
    checkResult({
      errors: [`demo: sdk-runtime-import: the bundle imports ${brand.packageScope}/plugin-sdk at run time`],
    }),
  );
  assert.equal(check.status, 'fail');
  assert.match(check.message, /sdk-runtime-import/);
});

test('imports passes when clean', () => {
  assert.equal(importsCheck(checkResult()).status, 'pass');
});

test('license MIT Apache-2.0 and AGPL-3.0-only pass with LICENSE file', () => {
  const dir = tempDir('gate-lic-');
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'text\n');
  try {
    for (const license of ['MIT', 'Apache-2.0', 'AGPL-3.0-only']) {
      assert.equal(checkLicense({ license, sourceDir: dir }).status, 'pass', license);
    }
  } finally {
    rmTree(dir);
  }
});

test('license empty UNLICENSED SEE LICENSE and unknown fail', () => {
  const dir = tempDir('gate-lic-bad-');
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'text\n');
  try {
    assert.equal(checkLicense({ license: '', sourceDir: dir }).status, 'fail');
    assert.equal(checkLicense({ license: 'UNLICENSED', sourceDir: dir }).status, 'fail');
    assert.equal(checkLicense({ license: 'SEE LICENSE IN x', sourceDir: dir }).status, 'fail');
    assert.equal(checkLicense({ license: 'Proprietary', sourceDir: dir }).status, 'fail');
  } finally {
    rmTree(dir);
  }
});

test('license fails when LICENSE file is missing', () => {
  const dir = tempDir('gate-lic-missing-');
  try {
    const check = checkLicense({ license: 'MIT', sourceDir: dir });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /LICENSE/);
  } finally {
    rmTree(dir);
  }
});

test('dependency-audit no package.json passes with note', async () => {
  const dir = tempDir('gate-audit-none-');
  try {
    const check = await checkDependencyAudit({
      sourceDir: dir,
      runners: { npm: async () => ({ code: 1, stdout: '', stderr: '' }), git: async () => ({}) },
    });
    assert.equal(check.status, 'pass');
    assert.match(check.message, /no dependencies/);
  } finally {
    rmTree(dir);
  }
});

test('dependency-audit package.json without lockfile fails', async () => {
  const dir = tempDir('gate-audit-nolock-');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n');
  try {
    const check = await checkDependencyAudit({
      sourceDir: dir,
      runners: { npm: async () => ({ code: 0, stdout: '{}', stderr: '' }), git: async () => ({}) },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /commit your lockfile/);
  } finally {
    rmTree(dir);
  }
});

test('dependency-audit calls npm with exact args and passes on exit 0', async () => {
  const dir = tempDir('gate-audit-ok-');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
  /** @type {string[] | null} */
  let seen = null;
  try {
    const check = await checkDependencyAudit({
      sourceDir: dir,
      runners: {
        npm: async (args, options) => {
          seen = args;
          assert.equal(options.cwd, dir);
          return { code: 0, stdout: '{}', stderr: '' };
        },
        git: async () => ({}),
      },
    });
    assert.deepEqual(seen, auditArgs());
    assert.deepEqual(seen, ['audit', '--omit=dev', '--audit-level=high', '--json']);
    assert.equal(check.status, 'pass');
  } finally {
    rmTree(dir);
  }
});

test('dependency-audit fails with advisory count from JSON', async () => {
  const dir = tempDir('gate-audit-vuln-');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
  try {
    const check = await checkDependencyAudit({
      sourceDir: dir,
      runners: {
        npm: async () => ({
          code: 1,
          stdout: JSON.stringify({ metadata: { vulnerabilities: { high: 2, critical: 1 } } }),
          stderr: '',
        }),
        git: async () => ({}),
      },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /3 high or critical/);
  } finally {
    rmTree(dir);
  }
});

test('dependency-audit unparsable body fails audit could not run', async () => {
  const dir = tempDir('gate-audit-badjson-');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
  try {
    const check = await checkDependencyAudit({
      sourceDir: dir,
      runners: {
        npm: async () => ({ code: 1, stdout: 'not-json', stderr: '' }),
        git: async () => ({}),
      },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /audit could not run/);
  } finally {
    rmTree(dir);
  }
});

test('dependency-audit timeout-style failure is not a silent pass', async () => {
  const dir = tempDir('gate-audit-timeout-');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
  try {
    const check = await checkDependencyAudit({
      sourceDir: dir,
      runners: {
        npm: async () => {
          throw new Error('timeout');
        },
        git: async () => ({}),
      },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /audit could not run/);
  } finally {
    rmTree(dir);
  }
});

test('slot-suites skip when no slots claimed', async () => {
  const dir = tempDir('gate-slots-empty-');
  try {
    const check = await checkSlotSuites({
      manifest: { slots: [] },
      bundleDir: dir,
    });
    assert.equal(check.status, 'skip');
    assert.match(check.message, /no slots claimed/);
  } finally {
    rmTree(dir);
  }
});

test('slot-suites skip when suite missing', async () => {
  const dir = tempDir('gate-slots-skip-');
  try {
    const check = await checkSlotSuites({
      manifest: { slots: [{ slot: 'payment', mode: 'multi' }] },
      bundleDir: dir,
      hasSuite: () => false,
    });
    assert.equal(check.status, 'skip');
    assert.match(check.message, /payment/);
  } finally {
    rmTree(dir);
  }
});

test('slot-suites fails naming part/id message', async () => {
  const dir = tempDir('gate-slots-fail-');
  try {
    const check = await checkSlotSuites({
      manifest: { slots: [{ slot: 'payment', mode: 'multi' }] },
      bundleDir: dir,
      hasSuite: () => true,
      runSlotSuite: async () => ({
        slot: 'payment',
        ok: false,
        results: [{ part: 'plugin', id: 'shape', status: 'fail', message: 'missing handler' }],
      }),
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /plugin\/shape: missing handler/);
  } finally {
    rmTree(dir);
  }
});

test('slot-suites passes when suite ok', async () => {
  const dir = tempDir('gate-slots-ok-');
  try {
    const check = await checkSlotSuites({
      manifest: { slots: [{ slot: 'tax', mode: 'exclusive' }] },
      bundleDir: dir,
      hasSuite: () => true,
      runSlotSuite: async () => ({
        slot: 'tax',
        ok: true,
        results: [{ part: 'host', id: 'mode', status: 'pass', message: '' }],
      }),
    });
    assert.equal(check.status, 'pass');
  } finally {
    rmTree(dir);
  }
});

test('file-policy fails on disallowed path', () => {
  const dir = tempDir('gate-files-bad-');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n');
  try {
    const check = checkFilePolicy({ bundleDir: dir });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /package\.json/);
  } finally {
    rmTree(dir);
  }
});

test('file-policy fails on symlink', () => {
  const dir = tempDir('gate-files-link-');
  fs.writeFileSync(path.join(dir, 'index.mjs'), 'export default {}\n');
  fs.symlinkSync(path.join(dir, 'index.mjs'), path.join(dir, 'copy.mjs'));
  try {
    const check = checkFilePolicy({ bundleDir: dir });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /symlink/);
  } finally {
    rmTree(dir);
  }
});

test('file-policy fails when too many files', () => {
  const dir = tempDir('gate-files-many-');
  for (let i = 0; i < 3; i += 1) fs.writeFileSync(path.join(dir, `f${i}.mjs`), 'x\n');
  try {
    const check = checkFilePolicy({
      bundleDir: dir,
      limits: { maxFiles: 2, maxFileBytes: 1000, maxTotalBytes: 1000 },
      rules: { maxFiles: 2, maxFileBytes: 1000, maxTotalBytes: 1000 },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /limit is 2/);
  } finally {
    rmTree(dir);
  }
});

test('file-policy fails when one file is too large', () => {
  const dir = tempDir('gate-files-big-');
  fs.writeFileSync(path.join(dir, 'index.mjs'), 'x'.repeat(50));
  try {
    const check = checkFilePolicy({
      bundleDir: dir,
      limits: { maxFiles: 10, maxFileBytes: 10, maxTotalBytes: 1000 },
      rules: { maxFiles: 10, maxFileBytes: 10, maxTotalBytes: 1000 },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /index\.mjs/);
  } finally {
    rmTree(dir);
  }
});

test('file-policy fails when total bytes exceed the cap', () => {
  const dir = tempDir('gate-files-total-');
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'x'.repeat(8));
  fs.writeFileSync(path.join(dir, 'b.mjs'), 'y'.repeat(8));
  try {
    const check = checkFilePolicy({
      bundleDir: dir,
      limits: { maxFiles: 10, maxFileBytes: 100, maxTotalBytes: 10 },
      rules: { maxFiles: 10, maxFileBytes: 100, maxTotalBytes: 10 },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /total/);
  } finally {
    rmTree(dir);
  }
});

test('file-policy passes a small allowed bundle', () => {
  const dir = tempDir('gate-files-ok-');
  fs.writeFileSync(path.join(dir, 'index.mjs'), 'export default {}\n');
  fs.writeFileSync(path.join(dir, 'plugin.json'), '{}\n');
  try {
    assert.equal(checkFilePolicy({ bundleDir: dir }).status, 'pass');
  } finally {
    rmTree(dir);
  }
});

test('version-immutable fails when published hash differs', () => {
  const check = versionImmutableCheck({
    entry: entry(HEX64),
    previousIndex: { plugins: [entry(HEX64B)] },
  });
  assert.equal(check.status, 'fail');
  assert.match(check.message, new RegExp(HEX64B.slice(0, 12)));
  assert.match(check.message, new RegExp(HEX64.slice(0, 12)));
});

test('version-immutable passes on same hash', () => {
  assert.equal(
    versionImmutableCheck({ entry: entry(HEX64), previousIndex: { plugins: [entry(HEX64)] } }).status,
    'pass',
  );
});

test('version-immutable passes for a new version', () => {
  assert.equal(versionImmutableCheck({ entry: entry(), previousIndex: null }).status, 'pass');
  assert.match(versionImmutableCheck({ entry: entry(), previousIndex: null }).message, /new version/);
});

test('source-pin fails when tag commit differs', async () => {
  const dir = tempDir('gate-pin-');
  try {
    const check = await sourcePinCheck({
      pointer: pointer(HEX40),
      version: '0.1.0',
      sourceDir: dir,
      runners: {
        git: async (args) => {
          if (args[0] === 'ls-remote') {
            return { code: 0, stdout: `${HEX40B}\trefs/tags/v0.1.0\n`, stderr: '' };
          }
          return { code: 0, stdout: `${HEX40}\n`, stderr: '' };
        },
        npm: async () => ({}),
      },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /resolves to/);
  } finally {
    rmTree(dir);
  }
});

test('source-pin fails when tag is missing', async () => {
  const dir = tempDir('gate-pin-miss-');
  try {
    const check = await sourcePinCheck({
      pointer: pointer(HEX40),
      version: '0.1.0',
      sourceDir: dir,
      runners: {
        git: async (args) => {
          if (args[0] === 'ls-remote') return { code: 0, stdout: '', stderr: '' };
          return { code: 0, stdout: `${HEX40}\n`, stderr: '' };
        },
        npm: async () => ({}),
      },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /missing/);
  } finally {
    rmTree(dir);
  }
});

test('source-pin fails when HEAD differs from pointer commit', async () => {
  const dir = tempDir('gate-pin-head-');
  try {
    const check = await sourcePinCheck({
      pointer: pointer(HEX40),
      version: '0.1.0',
      sourceDir: dir,
      runners: {
        git: async (args) => {
          if (args[0] === 'ls-remote') {
            return { code: 0, stdout: `${HEX40}\trefs/tags/v0.1.0\n`, stderr: '' };
          }
          return { code: 0, stdout: `${HEX40B}\n`, stderr: '' };
        },
        npm: async () => ({}),
      },
    });
    assert.equal(check.status, 'fail');
    assert.match(check.message, /HEAD/);
  } finally {
    rmTree(dir);
  }
});

test('source-pin passes when tag and HEAD match', async () => {
  const dir = tempDir('gate-pin-ok-');
  try {
    const check = await sourcePinCheck({
      pointer: pointer(HEX40),
      version: '0.1.0',
      sourceDir: dir,
      runners: {
        git: async (args) => {
          if (args[0] === 'ls-remote') {
            return { code: 0, stdout: `${HEX40}\trefs/tags/v0.1.0\n`, stderr: '' };
          }
          return { code: 0, stdout: `${HEX40}\n`, stderr: '' };
        },
        npm: async () => ({}),
      },
    });
    assert.equal(check.status, 'pass');
  } finally {
    rmTree(dir);
  }
});

test('parsePointer refuses a leading slash path', () => {
  const parsed = parsePointer(
    Buffer.from(
      JSON.stringify({
        format: 1,
        name: 'demo',
        repository: 'https://github.com/acme/demo',
        versions: [{ version: '0.1.0', tag: 'v0.1.0', commit: HEX40, path: '/abs' }],
      }),
    ),
  );
  assert.equal(parsed.ok, false);
});

test('gate ok is false when a required check is skip', async () => {
  const dir = tempDir('gate-skip-required-');
  fs.writeFileSync(path.join(dir, 'index.mjs'), 'export default {}\n');
  try {
    const gate = await runGate({
      pointer: pointer(),
      version: '0.1.0',
      sourceDir: dir,
      bundleDir: dir,
      entry: entry(),
      runners: {
        git: async (args) => {
          if (args[0] === 'ls-remote') {
            return { code: 0, stdout: `${HEX40}\trefs/tags/v0.1.0\n`, stderr: '' };
          }
          return { code: 0, stdout: `${HEX40}\n`, stderr: '' };
        },
        npm: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      },
      checkResult: checkResult({ manifest: null, bundle: null, errors: ['demo: not valid JSON'] }),
    });
    assert.equal(gate.ok, false);
  } finally {
    rmTree(dir);
  }
});

test('real npm runner --version is cheap or skipped', async () => {
  const { defaultRunners } = await import('../src/runners.mjs');
  const result = await defaultRunners.npm(['--version'], { cwd: process.cwd(), timeoutMs: 10_000 });
  if (result.code !== 0) {
    console.log('skip: npm is not available on PATH');
    return;
  }
  assert.match(result.stdout.trim(), /^\d+\./);
});
