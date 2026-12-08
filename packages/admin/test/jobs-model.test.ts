import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeSchedule,
  failedCount,
  type JobRow,
  nextRunsRequest,
  RETRY_MAX,
  retryText,
  STATUS_TONE,
} from '../src/pages/jobs/model.ts';

const t = (key: string, p: Record<string, string | number> = {}) => {
  if (key === 'jobs.every_minute') return 'Every minute';
  if (key === 'jobs.every_minutes') return `Every ${p.count} minutes`;
  if (key === 'jobs.every_hours') return `Every ${p.count} hours`;
  if (key === 'jobs.every_seconds') return `Every ${p.count} seconds`;
  if (key === 'jobs.daily_at') return `Every day at ${p.time} UTC`;
  if (key === 'jobs.retry_state') return `Retry ${p.attempt} of ${p.max} at ${p.time}`;
  return key;
};

test('describeSchedule formats every-minute cron', () => {
  assert.equal(describeSchedule('* * * * *', t), 'Every minute');
});

test('describeSchedule formats stepped minutes', () => {
  assert.equal(describeSchedule('*/15 * * * *', t), 'Every 15 minutes');
});

test('describeSchedule formats daily at hour:minute UTC', () => {
  assert.equal(describeSchedule('30 14 * * *', t), 'Every day at 14:30 UTC');
});

test('describeSchedule falls back to the raw cron string', () => {
  assert.equal(describeSchedule('0 0 1 * *', t), '0 0 1 * *');
});

test('describeSchedule formats every_ms hours and minutes', () => {
  assert.equal(describeSchedule({ every_ms: 3_600_000 }, t), 'Every 1 hours');
  assert.equal(describeSchedule({ every_ms: 120_000 }, t), 'Every 2 minutes');
  assert.equal(describeSchedule({ every_ms: 5_000 }, t), 'Every 5 seconds');
});

test('retryText names attempt and time while retrying', () => {
  const row: Pick<JobRow, 'status' | 'attempts' | 'next_run_at'> = {
    status: 'retrying',
    attempts: 2,
    next_run_at: '2026-12-08T14:05:00.000Z',
  };
  assert.equal(
    retryText(row, () => '14:05', t),
    `Retry 2 of ${RETRY_MAX} at 14:05`,
  );
});

test('retryText is null when not retrying', () => {
  assert.equal(
    retryText({ status: 'failed', attempts: 2, next_run_at: '2026-12-08T14:05:00.000Z' }, () => '14:05', t),
    null,
  );
});

test('STATUS_TONE maps failed to danger and retrying to warning', () => {
  assert.equal(STATUS_TONE.failed, 'danger');
  assert.equal(STATUS_TONE.retrying, 'warning');
});

test('failedCount counts only failed rows', () => {
  assert.equal(
    failedCount([{ status: 'failed' } as JobRow, { status: 'succeeded' } as JobRow, { status: 'failed' } as JobRow]),
    2,
  );
});

test('nextRunsRequest builds the cursor query', () => {
  assert.equal(nextRunsRequest('core', 'prune', null, 5), '/api/jobs/core/prune/runs?limit=5');
  assert.equal(nextRunsRequest('core', 'prune', 'run-9', 5), '/api/jobs/core/prune/runs?limit=5&before=run-9');
});
