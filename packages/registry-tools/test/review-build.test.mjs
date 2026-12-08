import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseIndex } from '#contracts/src/registry/index-format.mjs';
import { buildIndex, indexBuild } from '../src/build-index.mjs';
import { reviewCheck } from '../src/main.mjs';
import { makeReviewDecision } from '../src/review/decide.mjs';
import { findPreviousEntry, reviewNeeded } from '../src/review/needed.mjs';
import { pluginEntry, rmTree, tempDir, writeJson } from './helpers.mjs';

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const now = new Date('2027-01-10T12:00:00.000Z');

function plainPlugin(overrides = {}) {
  return pluginEntry({
    name: 'widget',
    version: '1.0.0',
    type: 'example',
    capabilities: ['data:own'],
    network_domains: [],
    payment_origins: { script: [], frame: [], connect: [] },
    dependencies: [],
    reviewed: false,
    source: {
      repository: 'https://github.com/acme/widget',
      tag: 'v1.0.0',
      commit: COMMIT_A,
    },
    review: { at: '2027-01-03', commit: COMMIT_A },
    ...overrides,
  });
}

function writeReviewFixtures(root, { records, reviewers = ['maintainer-one'] }) {
  const reviewsDir = path.join(root, 'reviews');
  fs.mkdirSync(reviewsDir, { recursive: true });
  for (const [name, reviews] of Object.entries(records)) {
    writeJson(path.join(reviewsDir, `${name}.json`), {
      format: 1,
      name,
      reviews,
    });
  }
  const reviewersFile = path.join(root, 'reviewers.json');
  writeJson(reviewersFile, { format: 1, reviewers });
  return { reviewsDir, reviewersFile };
}

test('index build with a matching record labels only that entry reviewed', () => {
  const alpha = plainPlugin({ name: 'alpha', version: '1.0.0' });
  const beta = plainPlugin({
    name: 'beta',
    version: '1.0.0',
    source: { ...plainPlugin().source, commit: COMMIT_B },
    review: { at: '2027-01-03', commit: COMMIT_B },
  });
  const records = new Map([
    [
      'alpha',
      [
        {
          version: '1.0.0',
          commit: COMMIT_A,
          reviewer: 'maintainer-one',
          at: '2027-01-09T00:00:00.000Z',
        },
      ],
    ],
  ]);
  const built = buildIndex({
    entries: [alpha, beta],
    previous: null,
    now,
    signingKeyId: 'ci-2027-01',
    reviewDecision: makeReviewDecision({
      records,
      reviewers: ['maintainer-one'],
      now,
    }),
  });
  assert.equal(built.index.plugins[0].reviewed, true);
  assert.deepEqual(built.index.plugins[0].review, {
    at: '2027-01-09T00:00:00.000Z',
    commit: COMMIT_A,
  });
  assert.equal(built.index.plugins[1].reviewed, false);
  const parsed = parseIndex(built.bytes);
  assert.equal(parsed.ok, true);
});

test('index build without reviews keeps the default of no review', () => {
  const root = tempDir();
  try {
    const entries = path.join(root, 'entries');
    const out = path.join(root, 'out');
    fs.mkdirSync(entries, { recursive: true });
    writeJson(path.join(entries, 'widget.json'), plainPlugin({ reviewed: true }));
    const result = indexBuild(
      {
        entries,
        out,
        'signing-key-id': 'ci-2027-01',
      },
      { now },
    );
    assert.equal(result.code, 0);
    const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
    assert.equal(index.plugins[0].reviewed, false);
  } finally {
    rmTree(root);
  }
});

test('index build with only reviews or only reviewers is a usage error', () => {
  assert.throws(
    () =>
      indexBuild({
        entries: '/tmp',
        out: '/tmp',
        'signing-key-id': 'ci',
        reviews: '/tmp/reviews',
      }),
    /both --reviews and --reviewers/,
  );
  assert.throws(
    () =>
      indexBuild({
        entries: '/tmp',
        out: '/tmp',
        'signing-key-id': 'ci',
        reviewers: '/tmp/reviewers.json',
      }),
    /both --reviews and --reviewers/,
  );
});

test('index build with review records labels the matching entry through the CLI path', () => {
  const root = tempDir();
  try {
    const entries = path.join(root, 'entries');
    const out = path.join(root, 'out');
    fs.mkdirSync(entries, { recursive: true });
    writeJson(path.join(entries, 'alpha.json'), plainPlugin({ name: 'alpha' }));
    writeJson(
      path.join(entries, 'beta.json'),
      plainPlugin({
        name: 'beta',
        source: { repository: 'https://github.com/acme/beta', tag: 'v1.0.0', commit: COMMIT_B },
        review: { at: '2027-01-03', commit: COMMIT_B },
      }),
    );
    const { reviewsDir, reviewersFile } = writeReviewFixtures(root, {
      records: {
        alpha: [
          {
            version: '1.0.0',
            commit: COMMIT_A,
            reviewer: 'maintainer-one',
            at: '2027-01-09T00:00:00.000Z',
          },
        ],
      },
    });
    // First listings need records under the review policy; give alpha a record and skip policy
    // by also providing a previous index that already listed both as unchanged? No — first
    // listing requires review. Provide records for both so build succeeds, then assert labels.
    writeJson(path.join(reviewsDir, 'beta.json'), {
      format: 1,
      name: 'beta',
      reviews: [
        {
          version: '1.0.0',
          commit: COMMIT_B,
          reviewer: 'maintainer-one',
          at: '2027-01-09T00:00:00.000Z',
        },
      ],
    });
    const result = indexBuild(
      {
        entries,
        out,
        'signing-key-id': 'ci-2027-01',
        reviews: reviewsDir,
        reviewers: reviewersFile,
      },
      { now },
    );
    assert.equal(result.code, 0);
    const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
    assert.equal(index.plugins.find((p) => p.name === 'alpha')?.reviewed, true);
    assert.equal(index.plugins.find((p) => p.name === 'beta')?.reviewed, true);
    assert.equal(parseIndex(fs.readFileSync(path.join(out, 'index.json'))).ok, true);
  } finally {
    rmTree(root);
  }
});

test('index build fails with review_required when a first listing has no record', () => {
  const root = tempDir();
  try {
    const entries = path.join(root, 'entries');
    const out = path.join(root, 'out');
    fs.mkdirSync(entries, { recursive: true });
    writeJson(path.join(entries, 'widget.json'), plainPlugin());
    const { reviewsDir, reviewersFile } = writeReviewFixtures(root, { records: {} });
    assert.throws(
      () =>
        indexBuild(
          {
            entries,
            out,
            'signing-key-id': 'ci-2027-01',
            reviews: reviewsDir,
            reviewers: reviewersFile,
          },
          { now },
        ),
      (error) => {
        assert.equal(error.code, 'review_required');
        assert.match(error.message, /widget@1\.0\.0/);
        assert.match(error.message, /first listing/);
        return true;
      },
    );
    assert.equal(fs.existsSync(path.join(out, 'index.json')), false);
  } finally {
    rmTree(root);
  }
});

test('entry that does not need review builds with reviewed false', () => {
  const previousEntry = plainPlugin({ version: '1.0.0' });
  const entry = plainPlugin({
    version: '1.0.1',
    source: { ...plainPlugin().source, tag: 'v1.0.1', commit: COMMIT_B },
    review: { at: '2027-01-03', commit: COMMIT_B },
  });
  const previous = { version: 1, plugins: [previousEntry], revoked: [] };
  const built = buildIndex({
    entries: [entry],
    previous,
    now,
    signingKeyId: 'ci-2027-01',
    reviewDecision: makeReviewDecision({ records: new Map(), reviewers: ['maintainer-one'], now }),
    reviewPolicy: (row) => reviewNeeded({ entry: row, previous: findPreviousEntry(previous, row.name) }),
  });
  assert.equal(built.index.plugins[0].reviewed, false);
});

test('entry with a record builds reviewed true whether or not it needed one', () => {
  const previousEntry = plainPlugin({ version: '1.0.0' });
  const entry = plainPlugin({
    version: '1.0.1',
    source: { repository: 'https://github.com/acme/widget', tag: 'v1.0.1', commit: COMMIT_B },
    review: { at: '2027-01-03', commit: COMMIT_B },
  });
  const previous = { version: 1, plugins: [previousEntry], revoked: [] };
  const records = new Map([
    [
      'widget',
      [
        {
          version: '1.0.1',
          commit: COMMIT_B,
          reviewer: 'maintainer-one',
          at: '2027-01-09T00:00:00.000Z',
        },
      ],
    ],
  ]);
  const built = buildIndex({
    entries: [entry],
    previous,
    now,
    signingKeyId: 'ci-2027-01',
    reviewDecision: makeReviewDecision({ records, reviewers: ['maintainer-one'], now }),
    reviewPolicy: (row) => reviewNeeded({ entry: row, previous: findPreviousEntry(previous, row.name) }),
  });
  assert.equal(built.index.plugins[0].reviewed, true);
});

test('sensitive plugin with no record blocks every version including a patch with no changes', () => {
  const previousEntry = pluginEntry({
    name: 'payment-x',
    version: '1.2.0',
    type: 'payment',
    reviewed: true,
  });
  const entry = pluginEntry({
    name: 'payment-x',
    version: '1.2.1',
    type: 'payment',
    reviewed: false,
    source: {
      repository: 'https://github.com/acme/payment-x',
      tag: 'v1.2.1',
      commit: COMMIT_B,
    },
    review: { at: '2027-01-03', commit: COMMIT_B },
  });
  const previous = { version: 1, plugins: [previousEntry], revoked: [] };
  assert.throws(
    () =>
      buildIndex({
        entries: [entry],
        previous,
        now,
        signingKeyId: 'ci-2027-01',
        reviewDecision: makeReviewDecision({
          records: new Map(),
          reviewers: ['maintainer-one'],
          now,
        }),
        reviewPolicy: (row) => reviewNeeded({ entry: row, previous: findPreviousEntry(previous, row.name) }),
      }),
    (error) => {
      assert.equal(error.code, 'review_required');
      assert.match(error.message, /sensitive plugin/);
      return true;
    },
  );
});

test('label is never copied forward from the previous index without a matching record', () => {
  const previousEntry = plainPlugin({
    version: '1.0.0',
    reviewed: true,
    review: { at: '2027-01-02', commit: COMMIT_A },
  });
  const entry = plainPlugin({
    version: '1.0.0',
    reviewed: true,
    review: { at: '2027-01-02', commit: COMMIT_A },
  });
  const previous = { version: 1, plugins: [previousEntry], revoked: [] };
  const built = buildIndex({
    entries: [entry],
    previous,
    now,
    signingKeyId: 'ci-2027-01',
    reviewDecision: makeReviewDecision({ records: new Map(), reviewers: ['maintainer-one'], now }),
  });
  assert.equal(built.index.plugins[0].reviewed, false);
});

test('review check prints status lines and exits 1 when blocked', () => {
  const root = tempDir();
  try {
    const entries = path.join(root, 'entries');
    fs.mkdirSync(entries, { recursive: true });
    writeJson(path.join(entries, 'widget.json'), plainPlugin());
    writeJson(
      path.join(entries, 'safe.json'),
      plainPlugin({
        name: 'safe',
        version: '1.1.0',
        source: { repository: 'https://github.com/acme/safe', tag: 'v1.1.0', commit: COMMIT_B },
        review: { at: '2027-01-03', commit: COMMIT_B },
      }),
    );
    const previousBuilt = buildIndex({
      entries: [plainPlugin({ name: 'safe', version: '1.0.0' })],
      previous: null,
      now: new Date('2027-01-01T00:00:00.000Z'),
      signingKeyId: 'ci-2027-01',
    });
    const previousPath = path.join(root, 'previous.json');
    fs.writeFileSync(previousPath, previousBuilt.bytes);
    const { reviewsDir, reviewersFile } = writeReviewFixtures(root, { records: {} });
    const result = reviewCheck(
      {
        entries,
        reviews: reviewsDir,
        reviewers: reviewersFile,
        previous: previousPath,
      },
      { now },
    );
    assert.equal(result.code, 1);
    assert.match(result.out, /widget@1\.0\.0: needs review: first listing/);
    assert.match(result.out, /safe@1\.1\.0: ok/);
    assert.match(result.out, /summary: 1 ok, 1 need review/);
    assert.doesNotMatch(result.out, /"format"/);
  } finally {
    rmTree(root);
  }
});

test('review check marks reviewed entries', () => {
  const root = tempDir();
  try {
    const entries = path.join(root, 'entries');
    fs.mkdirSync(entries, { recursive: true });
    writeJson(path.join(entries, 'widget.json'), plainPlugin());
    const { reviewsDir, reviewersFile } = writeReviewFixtures(root, {
      records: {
        widget: [
          {
            version: '1.0.0',
            commit: COMMIT_A,
            reviewer: 'maintainer-one',
            at: '2027-01-09T00:00:00.000Z',
          },
        ],
      },
    });
    const result = reviewCheck(
      {
        entries,
        reviews: reviewsDir,
        reviewers: reviewersFile,
      },
      { now },
    );
    assert.equal(result.code, 0);
    assert.match(result.out, /widget@1\.0\.0: ok \(reviewed\)/);
  } finally {
    rmTree(root);
  }
});
