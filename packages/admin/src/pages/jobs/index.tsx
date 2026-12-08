import { useEffect, useState } from 'react';
import { formatDate, formatRelative } from '../../i18n/format.ts';
import {
  Badge,
  Banner,
  Button,
  DataTable,
  EmptyState,
  PageHeader,
  SidePanel,
  Skeleton,
  Stack,
} from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';
import { describeSchedule, type JobRow, nextRunsRequest, retryText, STATUS_TONE } from './model.ts';

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; jobs: readonly JobRow[] };

type Run = {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  attempt: number;
  code: string | null;
  message: string | null;
  duration_ms: number | null;
};

export default function JobsPage({ signal, api, can, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [selected, setSelected] = useState<JobRow | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    void attempt;
    setState({ status: 'loading' });
    api
      .get<{ jobs: JobRow[] }>('/api/jobs', { signal })
      .then((body) => {
        setState({ status: 'ready', jobs: body.jobs ?? [] });
        announce(t('jobs.refreshed', { count: (body.jobs ?? []).length }));
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
      });
  }, [api, signal, attempt, announce, t]);

  async function openJob(job: JobRow) {
    setSelected(job);
    const body = await api.get<{ runs: Run[]; next_before: string | null }>(nextRunsRequest(job.plugin, job.id, null), {
      signal,
    });
    setRuns(body.runs ?? []);
    setNextBefore(body.next_before ?? null);
  }

  async function loadMore() {
    if (!selected || nextBefore === null) return;
    const body = await api.get<{ runs: Run[]; next_before: string | null }>(
      nextRunsRequest(selected.plugin, selected.id, nextBefore),
      { signal },
    );
    setRuns((prev) => [...prev, ...(body.runs ?? [])]);
    setNextBefore(body.next_before ?? null);
  }

  if (state.status === 'loading')
    return <Skeleton label={t('generic.loading', { thing: label('nav.platform.jobs') })} />;
  if (state.status === 'forbidden' || !can(PERMISSIONS.jobRead)) {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: PERMISSIONS.jobRead })}
      </Banner>
    );
  }
  if (state.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('jobs.jb_01_heading')}
        </h1>
        <p>{t('jobs.try_again')}</p>
        <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader
          title={label('nav.platform.jobs')}
          actions={
            <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              {t('jobs.refresh')}
            </Button>
          }
        />
      </div>
      {state.jobs.length === 0 ? (
        <EmptyState title={t('jobs.jb_01_heading')} description={t('jobs.jb_01_body')} />
      ) : (
        <DataTable
          widthEm={80}
          caption={label('nav.platform.jobs')}
          scrollLabel={t('jobs.table_scroll')}
          resultsText={t('jobs.results', { count: state.jobs.length })}
          rowId={(row) => `${row.plugin}/${row.id}`}
          rows={state.jobs}
          columns={[
            { id: 'plugin', priority: 1 as const, header: t('jobs.col_plugin'), cell: (row) => row.plugin },
            {
              id: 'id',
              priority: 1 as const,
              header: t('jobs.col_job'),
              cell: (row) => (
                <Button variant="ghost" onClick={() => void openJob(row)}>
                  {row.id}
                </Button>
              ),
            },
            {
              id: 'schedule',
              priority: 2 as const,
              header: t('jobs.col_schedule'),
              cell: (row) => describeSchedule(row.schedule, t),
            },
            {
              id: 'status',
              priority: 1 as const,
              header: t('jobs.col_status'),
              cell: (row) => (
                <Badge tone={STATUS_TONE[row.status]}>
                  {row.status === 'succeeded'
                    ? t('jobs.status_succeeded')
                    : row.status === 'failed'
                      ? t('jobs.status_failed')
                      : row.status === 'running'
                        ? t('jobs.status_running')
                        : row.status === 'retrying'
                          ? t('jobs.status_retrying')
                          : row.status === 'skipped'
                            ? t('jobs.status_skipped')
                            : t('jobs.status_never_run')}
                </Badge>
              ),
            },
            {
              id: 'last',
              priority: 2 as const,
              header: t('jobs.col_last'),
              cell: (row) =>
                row.last?.started_at ? (
                  <span title={formatDate(row.last.started_at, 'datetime')}>{formatRelative(row.last.started_at)}</span>
                ) : (
                  t('jobs.never_run')
                ),
            },
            {
              id: 'next',
              priority: 2 as const,
              header: t('jobs.col_next'),
              cell: (row) => {
                const retry = retryText(row, (iso) => formatDate(iso, 'time'), t);
                if (retry) return retry;
                return row.next_run_at ? (
                  <span title={formatDate(row.next_run_at, 'datetime')}>{formatRelative(row.next_run_at)}</span>
                ) : (
                  t('jobs.no_next')
                );
              },
            },
          ]}
        />
      )}
      <SidePanel
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={selected ? t('jobs.history_title', { job: selected.id }) : t('jobs.history_title_empty')}
      >
        {selected ? (
          <Stack gap="3">
            {retryText(selected, (iso) => formatDate(iso, 'time'), t) ? (
              <p>{retryText(selected, (iso) => formatDate(iso, 'time'), t)}</p>
            ) : null}
            <ul>
              {runs.map((run) => (
                <li key={run.id}>
                  {run.status} · {t('jobs.attempt', { n: run.attempt })} ·{' '}
                  {run.duration_ms !== null
                    ? t('jobs.duration_ms', { ms: run.duration_ms })
                    : t('jobs.duration_unknown')}
                  {run.message ? ` — ${run.message}` : ''}
                </li>
              ))}
            </ul>
            {nextBefore ? (
              <Button variant="secondary" onClick={() => void loadMore()}>
                {t('jobs.load_more')}
              </Button>
            ) : null}
          </Stack>
        ) : null}
      </SidePanel>
    </Stack>
  );
}
