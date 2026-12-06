import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkAlpha, MAX_DEVELOPERS, MIN_DEVELOPERS, parseDevelopers } from './alpha.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const HEADER = '| Handle | Alias | Area | Invited on |\n| --- | --- | --- | --- |\n';
const BLANK = '|  |  |  |  |\n';
const row = (handle, alias = 'a', area = 'plugins', date = '2026-01-01') =>
  `| ${handle} | ${alias} | ${area} | ${date} |\n`;
const table = (...rows) => `# Alpha developers\n\n${HEADER}${rows.join('')}\nAdd one row per developer.\n`;
const handles = (count, start = 0) => Array.from({ length: count }, (_, i) => row(`dev-${start + i}`));

const TEMPLATE_FORMS = ['bug_report.yml', 'plugin_feedback.yml', 'docs_problem.yml'];
const SECURITY_OK = [
  '# Security',
  '',
  '- Acknowledge: within 3 days.',
  '- Status update: within 14 days.',
  '- Public disclosure: after 90 days.',
  '',
].join('\n');

/**
 * Build a repository fixture that satisfies every file condition, with the given developer list text.
 * @param {string} developers
 * @param {{ skip?: string[], security?: string, formBody?: string }} [options]
 */
function fixture(
  developers,
  { skip = [], security = SECURITY_OK, formBody = 'name: Form\nbody:\n  - type: markdown\n' } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'alpha-check-'));
  const put = (relative, text) => {
    if (skip.includes(relative)) return;
    const full = join(root, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  put('ALPHA-DEVELOPERS.md', developers);
  put('SECURITY.md', security);
  put('ALPHA.md', '# Alpha\n');
  put('.github/ISSUE_TEMPLATE/config.yml', 'blank_issues_enabled: false\n');
  for (const form of TEMPLATE_FORMS) put(`.github/ISSUE_TEMPLATE/${form}`, formBody);
  return root;
}

/**
 * @param {string} developers
 * @param {Parameters<typeof fixture>[1]} [options]
 */
function check(developers, options) {
  const root = fixture(developers, options);
  try {
    return checkAlpha({ root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('parseDevelopers: no rows when every handle cell is empty', () => {
  const { rows } = parseDevelopers(table(BLANK, BLANK, BLANK, BLANK, BLANK));
  assert.equal(rows.length, 0);
});

test('parseDevelopers: reads handle, alias, area and invited date', () => {
  const { rows } = parseDevelopers(table(row('@octo-dev', 'builder', 'tax plugin', '2026-02-03')));
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { handle: rows[0].handle, alias: rows[0].alias, area: rows[0].area, invitedOn: rows[0].invitedOn },
    { handle: '@octo-dev', alias: 'builder', area: 'tax plugin', invitedOn: '2026-02-03' },
  );
});

test('parseDevelopers: handle forms follow the GitHub rules', () => {
  const valid = ['a', 'octo-dev', '@octo', 'a1-b2', 'x'.repeat(39)];
  const invalid = ['-lead', 'trail-', 'dou--ble', 'has space', 'under_score', 'x'.repeat(40), '@', 'a/b'];
  const { rows } = parseDevelopers(table(...[...valid, ...invalid].map((h) => row(h))));
  const byHandle = new Map(rows.map((r) => [r.handle, r.valid]));
  for (const handle of valid) assert.equal(byHandle.get(handle), true, `${handle} should be valid`);
  for (const handle of invalid) assert.equal(byHandle.get(handle), false, `${handle} should be invalid`);
});

test('parseDevelopers: an email address in any cell makes the row invalid', () => {
  const { rows } = parseDevelopers(
    table(row('octo', 'someone@host.test'), row('octo2', 'a', 'x', 'y@z.test'), row('octo3')),
  );
  assert.deepEqual(
    rows.map((r) => r.valid),
    [false, false, true],
  );
  assert.match(rows[0].problem, /email/i);
});

test('parseDevelopers: a placeholder word in any cell makes the row invalid', () => {
  for (const word of ['TODO', 'TBD', 'example', 'name here', 'Example']) {
    const { rows } = parseDevelopers(table(row('octo', word)));
    assert.equal(rows[0].valid, false, `${word} should be refused`);
    assert.match(rows[0].problem, /placeholder/i);
  }
});

test('parseDevelopers: duplicate handles count once and are reported', () => {
  const parsed = parseDevelopers(table(row('Octo'), row('@octo'), row('other')));
  assert.equal(parsed.unique.length, 2);
  assert.deepEqual(parsed.duplicates, ['octo']);
});

test('parseDevelopers: ignores separator rows and text outside the table', () => {
  const { rows } = parseDevelopers(
    `| not | the | table |\n| --- | --- | --- |\n| zed | a | b |\n\n${table(row('octo'))}`,
  );
  assert.deepEqual(
    rows.map((r) => r.handle),
    ['octo'],
  );
});

test('checkAlpha: zero developers fails with the count message', () => {
  const failures = check(table(BLANK, BLANK, BLANK, BLANK, BLANK));
  assert.deepEqual(failures, ['0 of 1 to 10 developers']);
});

test('checkAlpha: one developer passes', () => {
  assert.deepEqual(check(table(...handles(1))), []);
});

test('checkAlpha: ten developers pass', () => {
  assert.deepEqual(check(table(...handles(10))), []);
});

test('checkAlpha: eleven developers fail with the count message', () => {
  assert.deepEqual(check(table(...handles(11))), ['11 of 1 to 10 developers']);
});

test('checkAlpha: an email in a cell is reported as an invalid developer row', () => {
  const failures = check(table(...handles(5), row('mailer', 'someone@host.test')));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /developers/i);
  assert.match(failures[0], /email/i);
});

test('checkAlpha: a placeholder word is reported as an invalid developer row', () => {
  const failures = check(table(...handles(5), row('late', 'TBD')));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /placeholder/i);
});

test('checkAlpha: duplicate handles count once toward the total', () => {
  const atMax = check(table(...handles(10), row('dev-0'), row('DEV-0')));
  assert.ok(!atMax.some((line) => /of 1 to 10 developers/.test(line)), atMax.join('\n'));
  assert.ok(
    atMax.some((line) => /duplicate/i.test(line) && /dev-0/.test(line)),
    atMax.join('\n'),
  );
  const overMax = check(table(...handles(11), row('dev-0')));
  assert.ok(overMax.includes('11 of 1 to 10 developers'), overMax.join('\n'));
});

test('checkAlpha: a missing developer list fails', () => {
  const failures = check(table(...handles(5)), { skip: ['ALPHA-DEVELOPERS.md'] });
  assert.ok(
    failures.some((line) => line.includes('ALPHA-DEVELOPERS.md')),
    failures.join('\n'),
  );
});

test('checkAlpha: each missing file is named', () => {
  for (const file of [
    'SECURITY.md',
    'ALPHA.md',
    '.github/ISSUE_TEMPLATE/config.yml',
    ...TEMPLATE_FORMS.map((f) => `.github/ISSUE_TEMPLATE/${f}`),
  ]) {
    const failures = check(table(...handles(5)), { skip: [file] });
    assert.equal(failures.length, 1, `${file}: ${failures.join('\n')}`);
    assert.ok(failures[0].includes(file), failures[0]);
  }
});

test('checkAlpha: an issue form without name or body is refused', () => {
  const noBody = check(table(...handles(5)), { formBody: 'name: Form\n' });
  assert.equal(noBody.length, TEMPLATE_FORMS.length);
  assert.ok(noBody.every((line) => /body:/.test(line)));
  const noName = check(table(...handles(5)), { formBody: 'body:\n  - type: markdown\n' });
  assert.equal(noName.length, TEMPLATE_FORMS.length);
  assert.ok(noName.every((line) => /name:/.test(line)));
});

test('checkAlpha: the security file needs each timeline number next to its word', () => {
  const cases = {
    acknowledge:
      '- Status update: within 14 days.\n- Public disclosure: after 90 days.\n- We acknowledge a report soon.\n',
    update: '- Acknowledge: within 3 days.\n- Public disclosure: after 90 days.\n- We send a status update soon.\n',
    disclosure: '- Acknowledge: within 3 days.\n- Status update: within 14 days.\n- Public disclosure comes later.\n',
  };
  for (const [word, text] of Object.entries(cases)) {
    const failures = check(table(...handles(5)), { security: `# Security\n\n${text}` });
    assert.equal(failures.length, 1, `${word}: ${failures.join('\n')}`);
    assert.match(failures[0], new RegExp(word, 'i'));
  }
});

test('check-alpha command: exit 1 with one line per failure, exit 0 when clean', () => {
  const run = (root) =>
    spawnSync(process.execPath, [join(repoRoot, 'scripts/check-alpha.mjs'), '--root', root], { encoding: 'utf8' });
  const bad = fixture(table(BLANK, BLANK));
  const good = fixture(table(...handles(5)));
  try {
    const failed = run(bad);
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr.trim(), '0 of 1 to 10 developers');
    const passed = run(good);
    assert.equal(passed.status, 0, passed.stderr);
  } finally {
    rmSync(bad, { recursive: true, force: true });
    rmSync(good, { recursive: true, force: true });
  }
});

test('the shipped developer list passes the check with valid rows inside the 5-row table', () => {
  const text = readFileSync(join(repoRoot, 'ALPHA-DEVELOPERS.md'), 'utf8');
  const parsed = parseDevelopers(text);
  assert.ok(parsed.unique.length >= MIN_DEVELOPERS && parsed.unique.length <= MAX_DEVELOPERS);
  assert.equal(parsed.duplicates.length, 0);
  assert.ok(parsed.rows.every((entry) => entry.valid));
  const blankRows = text.split('\n').filter((line) => /^\|(\s*\|)+\s*$/.test(line));
  assert.equal(parsed.rows.length + blankRows.length, 5);
  assert.deepEqual(checkAlpha({ root: repoRoot }), []);
});

test('the alpha check runs in the phase gate only, never in everyday local CI', () => {
  for (const file of ['scripts/ci-local.sh', 'scripts/stage.mjs']) {
    assert.ok(!readFileSync(join(repoRoot, file), 'utf8').includes('alpha:check'), `${file} must not call alpha:check`);
  }
  const rootPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(rootPackage.scripts['alpha:check'], 'node scripts/check-alpha.mjs');
  for (const [name, command] of Object.entries(rootPackage.scripts)) {
    if (name !== 'alpha:check') assert.ok(!command.includes('alpha:check'), `script ${name} must not call alpha:check`);
  }
});
