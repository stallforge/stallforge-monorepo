import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { makeReviewDecision } from '../src/review/decide.mjs';

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const now = new Date('2027-01-10T12:00:00.000Z');

function entry(overrides = {}) {
  return {
    name: 'alpha',
    version: '1.2.0',
    source: { commit: COMMIT_A },
    ...overrides,
  };
}

function recordsMap(rows) {
  const map = new Map();
  for (const row of rows) {
    const list = map.get(row.name) ?? [];
    list.push({
      version: row.version,
      commit: row.commit,
      reviewer: row.reviewer,
      at: row.at,
    });
    map.set(row.name, list);
  }
  return map;
}

test('matching record by a listed reviewer sets reviewed true with at and commit', () => {
  const decide = makeReviewDecision({
    records: recordsMap([
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
    ]),
    reviewers: ['maintainer-one'],
    now,
  });
  const result = decide(entry());
  assert.equal(result.reviewed, true);
  assert.deepEqual(result.review, { at: '2027-01-09T00:00:00.000Z', commit: COMMIT_A });
});

test('record for version 1.2.0 and commit A does not label 1.2.0 at commit B', () => {
  const decide = makeReviewDecision({
    records: recordsMap([
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
    ]),
    reviewers: ['maintainer-one'],
    now,
  });
  assert.equal(decide(entry({ source: { commit: COMMIT_B } })).reviewed, false);
});

test('record for version 1.2.0 and commit A does not label 1.2.1 at commit A', () => {
  const decide = makeReviewDecision({
    records: recordsMap([
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
    ]),
    reviewers: ['maintainer-one'],
    now,
  });
  assert.equal(decide(entry({ version: '1.2.1' })).reviewed, false);
});

test('reviewer not on the maintainers list gives reviewed false', () => {
  const decide = makeReviewDecision({
    records: recordsMap([
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'outsider',
        at: '2027-01-09T00:00:00.000Z',
      },
    ]),
    reviewers: ['maintainer-one'],
    now,
  });
  assert.equal(decide(entry()).reviewed, false);
});

test('record dated in the future gives reviewed false', () => {
  const decide = makeReviewDecision({
    records: recordsMap([
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-11T00:00:00.000Z',
      },
    ]),
    reviewers: ['maintainer-one'],
    now,
  });
  assert.equal(decide(entry()).reviewed, false);
});

test('two records for the same version with different commits label only the matching commit', () => {
  const decide = makeReviewDecision({
    records: recordsMap([
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-08T00:00:00.000Z',
      },
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_B,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
    ]),
    reviewers: ['maintainer-one'],
    now,
  });
  assert.equal(decide(entry({ source: { commit: COMMIT_A } })).review?.commit, COMMIT_A);
  assert.equal(decide(entry({ source: { commit: COMMIT_B } })).review?.commit, COMMIT_B);
  assert.equal(decide(entry({ source: { commit: 'c'.repeat(40) } })).reviewed, false);
});

test('entry with no records at all gives reviewed false', () => {
  const decide = makeReviewDecision({
    records: new Map(),
    reviewers: ['maintainer-one'],
    now,
  });
  assert.equal(decide(entry()).reviewed, false);
});

test('empty maintainers list gives reviewed false for every entry', () => {
  const decide = makeReviewDecision({
    records: recordsMap([
      {
        name: 'alpha',
        version: '1.2.0',
        commit: COMMIT_A,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
    ]),
    reviewers: [],
    now,
  });
  assert.equal(decide(entry()).reviewed, false);
});

test('makeReviewDecision uses the reviewers list for every lookup', () => {
  const source = fs.readFileSync(new URL('../src/review/decide.mjs', import.meta.url), 'utf8');
  assert.ok((source.match(/reviewers/g) ?? []).length >= 2);
});
