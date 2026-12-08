import { useEffect, useMemo, useState } from 'react';
import { formatRelative } from '../../i18n/format.ts';
import { Badge, Banner, Button, Input, Select, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { buildList, countParams, type GroupEntry, readGroups } from './list.ts';

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; entries: readonly GroupEntry[] };

/** The settings landing page: every group that has a form, platform first, with search and a status filter. */
export default function SettingsIndex({ signal, api, can, query, href, go }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [q, setQ] = useState(typeof query.q === 'string' ? query.q : '');
  const [status, setStatus] = useState<'all' | 'attention'>(query.status === 'attention' ? 'attention' : 'all');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // `attempt` re-runs the load after the member presses Try again.
    void attempt;
    api.get('/api/admin/settings-form', { signal }).then(
      (body) =>
        setState({
          status: 'ready',
          entries: readGroups(body, (key, owner) => (key === '' ? owner : label(key))),
        }),
      (error: unknown) => {
        if (signal.aborted) return;
        const statusCode = error instanceof ApiError ? error.status : undefined;
        setState(statusCode === 403 ? { status: 'forbidden' } : { status: 'error' });
      },
    );
  }, [api, signal, label, attempt]);

  const shown = useMemo(
    () => (state.status === 'ready' ? buildList(state.entries, { query: q, status }) : []),
    [state, q, status],
  );
  if (state.status === 'loading') return <Skeleton label={t('generic.loading', { thing: t('settings.title') })} />;
  if (state.status === 'forbidden' || !can('setting:read')) {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: 'setting:read' })}
      </Banner>
    );
  }
  if (state.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <p>{t('generic.region_failed_body')}</p>
        <Button
          variant="primary"
          onClick={() => {
            setState({ status: 'loading' });
            setAttempt((n) => n + 1);
          }}
        >
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }
  if (state.entries.length === 0) {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('settings.title')}
        </h1>
        <p>{t('settings.none_title')}</p>
        <p>{t('settings.none_body')}</p>
      </Stack>
    );
  }

  return (
    <Stack gap="4">
      <h1 data-page-heading tabIndex={-1}>
        {t('settings.title')}
      </h1>
      <Input
        name="q"
        type="search"
        aria-label={t('settings.search_label')}
        value={q}
        onChange={(value) => setQ(value)}
      />
      <Select
        name="status"
        value={status}
        onChange={(v) => setStatus(v === 'attention' ? 'attention' : 'all')}
        options={[
          { value: 'all', label: t('settings.status_all') },
          { value: 'attention', label: t('settings.status_attention') },
        ]}
      />
      <p role="status">
        {shown.length === 0
          ? t('generic.gn_11_heading', { things: t('settings.title') })
          : t('settings.count', countParams(shown.length))}
      </p>
      {shown.length === 0 ? (
        <Button
          onClick={() => {
            setQ('');
            setStatus('all');
          }}
        >
          {t('generic.gn_11_button')}
        </Button>
      ) : (
        <ul>
          {shown.map((e) => (
            <li key={e.owner}>
              <a
                href={href(`/platform/settings/${encodeURIComponent(e.owner)}`)}
                onClick={(ev) => {
                  if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
                  ev.preventDefault();
                  go(`/platform/settings/${encodeURIComponent(e.owner)}`);
                }}
              >
                {e.title}
              </a>
              {e.attention === true ? <Badge tone="warning">{t('settings.attention')}</Badge> : null}
              {e.error ? <Badge tone="danger">{t('settings.group_error')}</Badge> : null}
              {e.changedAt ? (
                <span> {t('settings.changed', { when: formatRelative(e.changedAt, new Date()) })}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Stack>
  );
}
