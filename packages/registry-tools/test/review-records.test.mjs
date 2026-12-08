import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadReviewers, loadReviewRecords, parseReviewers, parseReviewRecords } from '../src/review/records.mjs';
import { rmTree, tempDir, writeJson } from './helpers.mjs';

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);

function validRecord(overrides = {}) {
  return {
    format: 1,
    name: 'alpha',
    reviews: [
      {
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

test('parseReviewRecords accepts a closed record file', () => {
  const parsed = parseReviewRecords(JSON.stringify(validRecord()), 'alpha');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].commit, COMMIT_A);
});

test('parseReviewRecords refuses an unknown key', () => {
  const parsed = parseReviewRecords(JSON.stringify({ ...validRecord(), extra: true }), 'alpha');
  assert.equal(parsed.ok, false);
  assert.match(parsed.errors[0], /unknown key extra/);
});

test('parseReviewRecords refuses a bad commit', () => {
  const body = validRecord();
  body.reviews[0].commit = 'not-a-commit';
  const parsed = parseReviewRecords(JSON.stringify(body), 'alpha');
  assert.equal(parsed.ok, false);
  assert.match(parsed.errors[0], /commit/);
});

test('parseReviewRecords refuses a name field that differs from the file name', () => {
  const parsed = parseReviewRecords(JSON.stringify(validRecord({ name: 'beta' })), 'alpha');
  assert.equal(parsed.ok, false);
  assert.match(parsed.errors[0], /must equal alpha/);
});

test('parseReviewRecords refuses a duplicate version and commit pair', () => {
  const body = validRecord({
    reviews: [
      {
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
      {
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-two',
        at: '2027-01-10T00:00:00.000Z',
      },
    ],
  });
  const parsed = parseReviewRecords(JSON.stringify(body), 'alpha');
  assert.equal(parsed.ok, false);
  assert.match(parsed.errors[0], /duplicate/);
});

test('parseReviewRecords refuses more than 500 records with the first error path', () => {
  const reviews = [];
  for (let i = 0; i < 501; i += 1) {
    reviews.push({
      version: `1.0.${i}`,
      commit: `${i.toString(16).padStart(40, '0')}`,
      reviewer: 'maintainer-one',
      at: '2027-01-09T00:00:00.000Z',
    });
  }
  const parsed = parseReviewRecords(JSON.stringify(validRecord({ reviews })), 'alpha');
  assert.equal(parsed.ok, false);
  assert.match(parsed.errors[0], /\/reviews: at most 500/);
});

test('loadReviewRecords refuses a symlinked records file', () => {
  const root = tempDir();
  try {
    const real = path.join(root, 'real.json');
    writeJson(real, validRecord());
    fs.symlinkSync(real, path.join(root, 'alpha.json'));
    assert.throws(() => loadReviewRecords(root), /symbolic link/);
  } finally {
    rmTree(root);
  }
});

test('loadReviewRecords refuses an oversized file', () => {
  const root = tempDir();
  try {
    const file = path.join(root, 'alpha.json');
    fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 1));
    assert.throws(() => loadReviewRecords(root), /limit is/);
  } finally {
    rmTree(root);
  }
});

test('loadReviewRecords maps files by plugin name', () => {
  const root = tempDir();
  try {
    writeJson(path.join(root, 'alpha.json'), validRecord());
    writeJson(
      path.join(root, 'beta.json'),
      validRecord({
        name: 'beta',
        reviews: [
          {
            version: '2.0.0',
            commit: COMMIT_B,
            reviewer: 'maintainer-one',
            at: '2027-01-08T00:00:00.000Z',
          },
        ],
      }),
    );
    const map = loadReviewRecords(root);
    assert.equal(map.get('alpha')?.length, 1);
    assert.equal(map.get('beta')?.[0].version, '2.0.0');
  } finally {
    rmTree(root);
  }
});

test('parseReviewers accepts a closed maintainers list', () => {
  const parsed = parseReviewers(JSON.stringify({ format: 1, reviewers: ['alice', 'bob-smith'] }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.reviewers, ['alice', 'bob-smith']);
});

test('parseReviewers refuses an unknown key and a bad handle', () => {
  assert.equal(parseReviewers(JSON.stringify({ format: 1, reviewers: [], extra: 1 })).ok, false);
  assert.equal(parseReviewers(JSON.stringify({ format: 1, reviewers: ['bad handle'] })).ok, false);
});

test('loadReviewers reads the maintainers file', () => {
  const root = tempDir();
  try {
    const file = path.join(root, 'reviewers.json');
    writeJson(file, { format: 1, reviewers: ['maintainer-one'] });
    assert.deepEqual(loadReviewers(file), ['maintainer-one']);
  } finally {
    rmTree(root);
  }
});
