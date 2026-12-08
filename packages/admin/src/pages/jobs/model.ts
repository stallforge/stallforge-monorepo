export type JobSchedule = string | { cron?: string; every_ms?: number };
export type JobRow = {
  plugin: string;
  id: string;
  schedule: JobSchedule;
  status: 'succeeded' | 'failed' | 'running' | 'retrying' | 'never_run' | 'skipped';
  last: {
    started_at: string;
    finished_at: string | null;
    duration_ms: number | null;
    attempt: number;
    code: string | null;
    message: string | null;
  } | null;
  next_run_at: string | null;
  attempts: number;
  running: boolean;
};
export const RETRY_MAX = 3;

/** Plain-language schedule, or the raw expression when it is not one of the shapes below. */
export function describeSchedule(
  schedule: JobSchedule,
  t: (key: string, p?: Record<string, string | number>) => string,
): string {
  const cron = typeof schedule === 'string' ? schedule : schedule.cron;
  if (cron === undefined) {
    const ms = typeof schedule === 'string' ? undefined : schedule.every_ms;
    if (ms === undefined) return String(schedule);
    if (ms % 3_600_000 === 0) return t('jobs.every_hours', { count: ms / 3_600_000 });
    if (ms % 60_000 === 0) return t('jobs.every_minutes', { count: ms / 60_000 });
    return t('jobs.every_seconds', { count: ms / 1000 });
  }
  const [min, hour, dom, mon, dow] = cron.trim().split(/\s+/);
  const pad = (n: string) => n.padStart(2, '0');
  if (min === '*' && hour === '*' && dom === '*' && mon === '*' && dow === '*') return t('jobs.every_minute');
  const step = /^\*\/(\d{1,2})$/.exec(min ?? '');
  if (step && hour === '*' && dom === '*' && mon === '*' && dow === '*')
    return t('jobs.every_minutes', { count: Number(step[1]) });
  if (
    typeof min === 'string' &&
    typeof hour === 'string' &&
    /^\d{1,2}$/.test(min) &&
    /^\d{1,2}$/.test(hour) &&
    dom === '*' &&
    mon === '*' &&
    dow === '*'
  ) {
    return t('jobs.daily_at', { time: `${pad(hour)}:${pad(min)}` });
  }
  return cron;
}

export function retryText(
  row: Pick<JobRow, 'status' | 'attempts' | 'next_run_at'>,
  formatTime: (iso: string) => string,
  t: (k: string, p: Record<string, string | number>) => string,
): string | null {
  if (row.status !== 'retrying' || row.next_run_at === null) return null;
  return t('jobs.retry_state', { attempt: row.attempts, max: RETRY_MAX, time: formatTime(row.next_run_at) });
}

export const STATUS_TONE: Record<JobRow['status'], 'success' | 'danger' | 'accent' | 'warning' | 'neutral'> = {
  succeeded: 'success',
  failed: 'danger',
  running: 'accent',
  retrying: 'warning',
  never_run: 'neutral',
  skipped: 'neutral',
};
export const failedCount = (rows: readonly JobRow[]): number => rows.filter((r) => r.status === 'failed').length;
/** Cursor paging for the run history drawer: the route answers newest first with next_before. */
export function nextRunsRequest(plugin: string, id: string, cursor: string | null, limit = 5): string {
  const q = new URLSearchParams({ limit: String(limit), ...(cursor ? { before: cursor } : {}) });
  return `/api/jobs/${encodeURIComponent(plugin)}/${encodeURIComponent(id)}/runs?${q}`;
}
