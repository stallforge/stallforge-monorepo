import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { checkText, overall, runUrl, sortChecks, worst } from '../src/pages/health/model.ts';

const doctor = (...statuses: ('passed' | 'warning' | 'failed' | 'not_checked')[]) => ({
  generated_at: '2026-12-08T10:00:00Z',
  cached: false,
  summary: { failed: 0, warnings: 0 },
  groups: [
    {
      id: 'runtime',
      title_key: 'health.group.runtime',
      checks: statuses.map((status, i) => ({ id: `c${i}`, status, detail: 'd' })),
    },
  ],
});

test('a failing check is never reported as healthy', () => {
  assert.equal(overall(doctor('passed', 'failed', 'warning')), 'failing');
  assert.equal(overall(doctor('passed', 'warning')), 'needs_attention');
  assert.equal(overall(doctor('passed', 'passed')), 'all_good');
});

test('not_checked counts as needs attention', () => {
  assert.equal(overall(doctor('passed', 'not_checked')), 'needs_attention');
});

test('failed rows sort first and ties keep the server order', () => {
  const rows = sortChecks([
    { id: 'a', status: 'passed' as const },
    { id: 'b', status: 'failed' as const },
    { id: 'c', status: 'failed' as const },
  ]);
  assert.deepEqual(
    rows.map((r) => r.id),
    ['b', 'c', 'a'],
  );
});

test('a check with no pack key falls back to the server text', () => {
  const text = checkText({ id: 'clock', status: 'warning', detail: 'Server clock differs by 7 s' }, () => null);
  assert.deepEqual(text, { detail: 'Server clock differs by 7 s', nextStep: null });
});

test('pack keys win over the server detail and supply a next step', () => {
  const text = checkText({ id: 'clock', status: 'failed', detail: 'server' }, (key) =>
    key.endsWith('.detail') ? 'pack detail' : key.endsWith('.next') ? 'fix the clock' : null,
  );
  assert.deepEqual(text, { detail: 'pack detail', nextStep: 'fix the clock' });
});

test('passed checks have no next step', () => {
  assert.equal(checkText({ id: 'node', status: 'passed', detail: 'ok' }, () => 'ignored').nextStep, null);
});

test('worst picks the highest severity', () => {
  assert.equal(worst(['passed', 'warning', 'failed']), 'failed');
});

test('runUrl adds fresh when asked', () => {
  assert.equal(runUrl(false), '/api/system/doctor');
  assert.equal(runUrl(true), '/api/system/doctor?fresh=true');
});

test('the health model starts no timer', () => {
  const source = fs.readFileSync(new URL('../src/pages/health/model.ts', import.meta.url), 'utf8');
  assert.equal(/setInterval|setTimeout/.test(source), false);
});
