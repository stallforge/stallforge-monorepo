import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildIndex, noReview } from '../src/build-index.mjs';
import { listJsonFiles, readBoundedFile, readJsonFiles } from '../src/fs-safe.mjs';
import { pluginEntry, rmTree, tempDir, writeJson } from './helpers.mjs';

const now = new Date('2027-01-10T12:00:00.000Z');

test('index build is deterministic for the same entries in any order', () => {
  const a = pluginEntry({ name: 'alpha', version: '1.0.0' });
  const b = pluginEntry({ name: 'beta', version: '2.0.0' });
  const first = buildIndex({
    entries: [b, a],
    previous: null,
    now,
    signingKeyId: 'ci-2027-01',
  });
  const second = buildIndex({
    entries: [a, b],
    previous: null,
    now,
    signingKeyId: 'ci-2027-01',
  });
  assert.deepEqual(first.bytes, second.bytes);
  assert.equal(first.index.plugins[0].name, 'alpha');
});

test('index build version is previous plus one and 1 with no previous', () => {
  const entry = pluginEntry();
  const first = buildIndex({ entries: [entry], previous: null, now, signingKeyId: 'ci-2027-01' });
  assert.equal(first.index.version, 1);
  const second = buildIndex({
    entries: [entry],
    previous: first.index,
    now,
    signingKeyId: 'ci-2027-01',
  });
  assert.equal(second.index.version, 2);
});

test('index build carries revoked from the previous index unchanged', () => {
  const revoked = [
    {
      name: 'payment-x',
      version: '1.1.0',
      critical: true,
      reason: 'key leak in the bundle',
      revoked_at: '2027-01-03T00:00:00.000Z',
    },
  ];
  const built = buildIndex({
    entries: [pluginEntry()],
    previous: { version: 4, revoked },
    now,
    signingKeyId: 'ci-2027-01',
  });
  assert.deepEqual(built.index.revoked, revoked);
});

test('index build stops on a schema error with the first error path', () => {
  assert.throws(
    () =>
      buildIndex({
        entries: [pluginEntry({ summary: '' })],
        previous: null,
        now,
        signingKeyId: 'ci-2027-01',
      }),
    /built index is invalid/,
  );
});

test('index build stops on duplicate name and version', () => {
  assert.throws(
    () =>
      buildIndex({
        entries: [pluginEntry(), pluginEntry()],
        previous: null,
        now,
        signingKeyId: 'ci-2027-01',
      }),
    /duplicate plugin payment-x@1\.2\.0/,
  );
});

test('default review callback marks nothing reviewed', () => {
  const built = buildIndex({
    entries: [pluginEntry({ reviewed: true })],
    previous: null,
    now,
    signingKeyId: 'ci-2027-01',
    reviewDecision: noReview,
  });
  assert.equal(built.index.plugins[0].reviewed, false);
});

test('review callback can approve only one entry', () => {
  const a = pluginEntry({ name: 'alpha', version: '1.0.0', reviewed: false });
  const b = pluginEntry({ name: 'beta', version: '1.0.0', reviewed: false });
  const built = buildIndex({
    entries: [a, b],
    previous: null,
    now,
    signingKeyId: 'ci-2027-01',
    reviewDecision: (entry) =>
      entry.name === 'alpha'
        ? { reviewed: true, review: { at: '2027-01-09', commit: 'c'.repeat(40) } }
        : { reviewed: false },
  });
  assert.equal(built.index.plugins[0].reviewed, true);
  assert.equal(built.index.plugins[0].review.commit, 'c'.repeat(40));
  assert.equal(built.index.plugins[1].reviewed, false);
});

test('author-supplied reviewed true is ignored unless the callback approves', () => {
  const built = buildIndex({
    entries: [pluginEntry({ reviewed: true, review: { at: '2027-01-02', commit: 'b'.repeat(40) } })],
    previous: null,
    now,
    signingKeyId: 'ci-2027-01',
    reviewDecision: () => ({ reviewed: false }),
  });
  assert.equal(built.index.plugins[0].reviewed, false);
});

test('fs-safe refuses more than 5000 entry files', () => {
  const root = tempDir();
  try {
    for (let i = 0; i < 3; i += 1) writeJson(path.join(root, `p${i}.json`), { ok: true });
    assert.throws(() => listJsonFiles(root, { maxFiles: 2 }), /limit is 2/);
  } finally {
    rmTree(root);
  }
});

test('fs-safe refuses a file above 1 MiB', () => {
  const root = tempDir();
  try {
    const file = path.join(root, 'huge.json');
    fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 1));
    assert.throws(() => readBoundedFile(file), /limit is/);
  } finally {
    rmTree(root);
  }
});

test('fs-safe refuses entry names outside the pattern', () => {
  const root = tempDir();
  try {
    writeJson(path.join(root, 'Bad Name.json'), { ok: true });
    assert.throws(() => listJsonFiles(root), /must match/);
  } finally {
    rmTree(root);
  }
});

test('fs-safe refuses symlinks', () => {
  const root = tempDir();
  try {
    const real = path.join(root, 'real.json');
    writeJson(real, { ok: true });
    const link = path.join(root, 'link.json');
    fs.symlinkSync(real, link);
    assert.throws(() => readJsonFiles(root), /symbolic link/);
  } finally {
    rmTree(root);
  }
});
