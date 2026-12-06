import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPackagePublish, checkWorkspacePublish, MAX_TARBALL_FILE_BYTES, parsePackJson } from './publish-check.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * @param {Record<string, unknown>} pkg
 * @param {Record<string, string>} [files]
 */
function makePkgFixture(pkg, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'publish-check-'));
  const pkgDir = join(root, 'packages', 'sample');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }, null, 2),
  );
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify(pkg, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(pkgDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return { root, pkgDir, relativeDir: 'packages/sample' };
}

function validPkg(overrides = {}) {
  return {
    name: '@example/sample',
    version: '0.1.0',
    license: 'Apache-2.0',
    type: 'module',
    exports: {
      '.': {
        types: './types/index.d.ts',
        default: './src/index.mjs',
      },
      './sub/*': './sub/*',
    },
    bin: {
      sample: './bin/sample.mjs',
    },
    main: './src/index.mjs',
    types: './types/index.d.ts',
    files: ['src', 'types', 'sub', 'bin'],
    publishConfig: {
      access: 'public',
      provenance: false,
    },
    repository: {
      type: 'git',
      url: 'git+https://github.com/example/repo.git',
      directory: 'packages/sample',
    },
    dependencies: {
      ajv: '8.20.0',
    },
    ...overrides,
  };
}

function cleanTarball() {
  return [
    { path: 'package.json', size: 512 },
    { path: 'README.md', size: 120 },
    { path: 'src/index.mjs', size: 64 },
    { path: 'types/index.d.ts', size: 64 },
    { path: 'sub/helper.mjs', size: 32 },
    { path: 'bin/sample.mjs', size: 40 },
  ];
}

function cleanDiskFiles() {
  return {
    'README.md': '# sample\n',
    'src/index.mjs': 'export const x = 1;\n',
    'types/index.d.ts': 'export declare const x: number;\n',
    'sub/helper.mjs': 'export const h = 1;\n',
    'bin/sample.mjs': '#!/usr/bin/env node\n',
  };
}

test('clean package fixture passes with stubbed npm pack output', () => {
  const pkg = validPkg();
  const { root } = makePkgFixture(pkg, cleanDiskFiles());
  try {
    const result = checkWorkspacePublish({
      root,
      publicMode: false,
      packRunner: () => JSON.stringify([{ name: pkg.name, files: cleanTarball() }]),
    });
    assert.deepEqual(result.failures, []);
    assert.equal(result.packages.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing export target fails and names the package and path', () => {
  const pkg = validPkg({
    exports: {
      '.': './src/index.mjs',
      './extra': './extra/feature.mjs',
    },
  });
  const { root } = makePkgFixture(pkg, {
    ...cleanDiskFiles(),
    'extra/feature.mjs': 'export const y = 2;\n',
  });
  try {
    const result = checkWorkspacePublish({
      root,
      packRunner: () => JSON.stringify([{ name: pkg.name, files: cleanTarball() }]),
    });
    assert.ok(
      result.failures.some((line) => line.includes('@example/sample') && line.includes('extra/feature.mjs')),
      result.failures.join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('wildcard export target missing from tarball fails and names the package and path', () => {
  const pkg = validPkg();
  const { root } = makePkgFixture(pkg, {
    ...cleanDiskFiles(),
    'sub/missing.mjs': 'export const m = 1;\n',
  });
  try {
    const result = checkWorkspacePublish({
      root,
      packRunner: () => JSON.stringify([{ name: pkg.name, files: cleanTarball() }]),
    });
    assert.ok(
      result.failures.some((line) => line.includes('@example/sample') && line.includes('sub/missing.mjs')),
      result.failures.join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('.env file included through files fails and names the path', () => {
  const pkg = validPkg({ files: ['src', 'types', 'sub', 'bin', '.env.local'] });
  const { root } = makePkgFixture(pkg, {
    ...cleanDiskFiles(),
    '.env.local': 'SECRET=1\n',
  });
  try {
    const result = checkWorkspacePublish({
      root,
      packRunner: () =>
        JSON.stringify([{ name: pkg.name, files: [...cleanTarball(), { path: '.env.local', size: 9 }] }]),
    });
    assert.ok(
      result.failures.some((line) => line.includes('.env.local')),
      result.failures.join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('forbidden test, key, pem, .tmp, node_modules and oversize files fail and name each path', () => {
  const pkg = validPkg();
  const tarball = [
    ...cleanTarball(),
    { path: 'test/unit.test.mjs', size: 10 },
    { path: 'fixtures/sample.json', size: 10 },
    { path: 'certs/dev.pem', size: 10 },
    { path: 'certs/dev.key', size: 10 },
    { path: '.tmp/scratch.txt', size: 10 },
    { path: 'node_modules/dep/index.js', size: 10 },
    { path: 'src/huge.bin', size: MAX_TARBALL_FILE_BYTES + 1 },
  ];
  const failures = checkPackagePublish({
    pkg,
    relativeDir: 'packages/sample',
    tarballFiles: tarball,
    publicMode: false,
  });
  for (const needle of [
    'test/unit.test.mjs',
    'fixtures/sample.json',
    'certs/dev.pem',
    'certs/dev.key',
    '.tmp/scratch.txt',
    'node_modules/dep/index.js',
    'src/huge.bin',
  ]) {
    assert.ok(
      failures.some((line) => line.includes(needle)),
      `expected failure mentioning ${needle}, got:\n${failures.join('\n')}`,
    );
  }
});

test('fixtures path is allowed when intentionally listed in package.json files', () => {
  const pkg = validPkg({ files: ['src', 'types', 'sub', 'bin', 'fixtures'] });
  const tarball = [...cleanTarball(), { path: 'fixtures/sample.json', size: 10 }];
  const failures = checkPackagePublish({
    pkg,
    relativeDir: 'packages/sample',
    tarballFiles: tarball,
    publicMode: false,
  });
  assert.deepEqual(failures, []);
});

test('caret, tilde, wildcard, and latest dependencies fail', () => {
  for (const range of ['^1.0.0', '~1.0.0', '*', 'latest']) {
    const pkg = validPkg({ dependencies: { foo: range } });
    const failures = checkPackagePublish({
      pkg,
      relativeDir: 'packages/sample',
      tarballFiles: cleanTarball(),
      publicMode: false,
    });
    assert.ok(
      failures.some((line) => line.includes('foo') && line.includes(range)),
      `expected failure for ${range}, got:\n${failures.join('\n')}`,
    );
  }
});

test('provenance true without --public fails; false with --public fails; true with --public passes', () => {
  const withProvTrue = validPkg({ publishConfig: { access: 'public', provenance: true } });
  const withoutPublic = checkPackagePublish({
    pkg: withProvTrue,
    relativeDir: 'packages/sample',
    tarballFiles: cleanTarball(),
    publicMode: false,
  });
  assert.ok(
    withoutPublic.some((line) => /provenance/i.test(line)),
    withoutPublic.join('\n'),
  );

  const withPublic = checkPackagePublish({
    pkg: withProvTrue,
    relativeDir: 'packages/sample',
    tarballFiles: cleanTarball(),
    publicMode: true,
  });
  assert.deepEqual(withPublic, []);

  const withProvFalse = validPkg({ publishConfig: { access: 'public', provenance: false } });
  const falseWithPublic = checkPackagePublish({
    pkg: withProvFalse,
    relativeDir: 'packages/sample',
    tarballFiles: cleanTarball(),
    publicMode: true,
  });
  assert.ok(
    falseWithPublic.some((line) => /provenance/i.test(line)),
    falseWithPublic.join('\n'),
  );
});

test('missing README fails', () => {
  const pkg = validPkg();
  const tarball = cleanTarball().filter((file) => file.path !== 'README.md');
  const failures = checkPackagePublish({
    pkg,
    relativeDir: 'packages/sample',
    tarballFiles: tarball,
    publicMode: false,
  });
  assert.ok(
    failures.some((line) => line.includes('README.md')),
    failures.join('\n'),
  );
});

test('missing publishConfig.access, invalid repository, and missing license fail', () => {
  const pkg = validPkg({
    license: '',
    publishConfig: { access: 'restricted', provenance: false },
    repository: { type: 'git', url: 'https://example.com/repo', directory: 'packages/other' },
  });
  const failures = checkPackagePublish({
    pkg,
    relativeDir: 'packages/sample',
    tarballFiles: cleanTarball(),
    publicMode: false,
  });
  assert.ok(
    failures.some((line) => /access/i.test(line)),
    failures.join('\n'),
  );
  assert.ok(
    failures.some((line) => /repository\.url/i.test(line)),
    failures.join('\n'),
  );
  assert.ok(
    failures.some((line) => /repository\.directory/i.test(line)),
    failures.join('\n'),
  );
  assert.ok(
    failures.some((line) => /license/i.test(line)),
    failures.join('\n'),
  );
});

test('parsePackJson accepts both array and workspace-object npm pack formats', () => {
  const arrayJson = JSON.stringify([{ name: '@example/a', files: [{ path: './README.md', size: 10 }] }]);
  assert.deepEqual(parsePackJson(arrayJson, '@example/a'), [{ path: 'README.md', size: 10 }]);

  const mapJson = JSON.stringify({ '@example/a': { name: '@example/a', files: [{ path: 'README.md', size: 12 }] } });
  assert.deepEqual(parsePackJson(mapJson, '@example/a'), [{ path: 'README.md', size: 12 }]);
});

test('private workspace packages are skipped and command exits 1 with one line per failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'publish-cmd-'));
  try {
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }, null, 2),
    );
    const privDir = join(root, 'packages', 'priv');
    mkdirSync(privDir, { recursive: true });
    writeFileSync(join(privDir, 'package.json'), JSON.stringify({ name: '@example/priv', private: true }, null, 2));

    const badDir = join(root, 'packages', 'bad');
    mkdirSync(join(badDir, 'src'), { recursive: true });
    writeFileSync(
      join(badDir, 'package.json'),
      JSON.stringify(
        validPkg({
          name: '@example/bad',
          repository: {
            type: 'git',
            url: 'git+https://github.com/example/repo.git',
            directory: 'packages/bad',
          },
          dependencies: { baddep: '^1.2.3' },
          exports: { '.': './src/index.mjs' },
          bin: undefined,
          main: undefined,
          types: undefined,
          files: ['src'],
        }),
        null,
        2,
      ),
    );
    writeFileSync(join(badDir, 'src/index.mjs'), 'export const a = 1;\n');

    const run = spawnSync(process.execPath, [join(repoRoot, 'scripts/check-publish.mjs'), '--root', root], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    const lines = run.stderr.trim().split('\n');
    assert.ok(lines.length >= 2, run.stderr);
    assert.ok(
      lines.some((line) => line.includes('README.md')),
      run.stderr,
    );
    assert.ok(
      lines.some((line) => line.includes('baddep')),
      run.stderr,
    );
    assert.ok(!lines.some((line) => line.includes('@example/priv')), run.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
