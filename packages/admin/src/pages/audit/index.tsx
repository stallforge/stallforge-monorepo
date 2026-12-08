import { useEffect, useState } from 'react';
import { formatDate } from '../../i18n/format.ts';
import {
  Banner,
  Button,
  DataTable,
  EmptyState,
  Field,
  Input,
  KeyValueList,
  PageHeader,
  SidePanel,
  Skeleton,
  Stack,
} from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';
import { type AuditFilters, beforeAfterRows, buildAuditQuery, cutValue, validateFilters } from './model.ts';

type Entry = {
  id: string;
  at: string;
  actor: { type?: string; id?: string } | null;
  action: string;
  target: string;
  outcome: string;
  details: unknown;
  request_id: string | null;
};

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; entries: Entry[]; next: string | null };

export default function AuditPage({ signal, api, can, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [filters, setFilters] = useState<AuditFilters>({
    actor: '',
    action: '',
    target: '',
    from: '',
    to: '',
  });
  const [state, setState] = useState<State>({ status: 'loading' });
  const [selected, setSelected] = useState<Entry | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [attempt, setAttempt] = useState(0);
  const filterErrors = validateFilters(filters);

  async function load(cursor: string | null, append: boolean) {
    const path = buildAuditQuery(filters, cursor, 100);
    if (path === null) return;
    if (!append) setState({ status: 'loading' });
    try {
      const body = await api.get<{ entries: Entry[]; next_before: string | null }>(path, { signal });
      setState((prev) => ({
        status: 'ready',
        entries: append && prev.status === 'ready' ? [...prev.entries, ...(body.entries ?? [])] : (body.entries ?? []),
        next: body.next_before ?? null,
      }));
      announce(t('audit.refreshed', { count: (body.entries ?? []).length }));
    } catch (error) {
      if (signal.aborted) return;
      setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the intentional reload trigger; filters apply on button press
  useEffect(() => {
    void attempt;
    void load(null, false);
  }, [attempt]);

  if (state.status === 'forbidden' || !can(PERMISSIONS.auditRead)) {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: PERMISSIONS.auditRead })}
      </Banner>
    );
  }

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader
          title={label('nav.platform.audit')}
          description={t('audit.audit_entries_cannot_be_edited_or_deleted')}
          actions={
            <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              {t('audit.refresh')}
            </Button>
          }
        />
      </div>
      <Stack gap="2">
        <Field name="actor" label={t('audit.filter_actor')}>
          <Input value={filters.actor} onChange={(actor) => setFilters((f) => ({ ...f, actor }))} />
        </Field>
        <Field name="action" label={t('audit.filter_action')}>
          <Input value={filters.action} onChange={(action) => setFilters((f) => ({ ...f, action }))} />
        </Field>
        <Field name="target" label={t('audit.filter_target')}>
          <Input value={filters.target} onChange={(target) => setFilters((f) => ({ ...f, target }))} />
        </Field>
        <Field name="from" label={t('audit.filter_from')}>
          <Input value={filters.from} onChange={(from) => setFilters((f) => ({ ...f, from }))} />
        </Field>
        <Field name="to" label={t('audit.filter_to')}>
          <Input value={filters.to} onChange={(to) => setFilters((f) => ({ ...f, to }))} />
        </Field>
        {filterErrors.includes('range_inverted') ? <Banner title={t('audit.range_inverted')} tone="danger" /> : null}
        {filterErrors.includes('bad_date') ? <Banner title={t('audit.bad_date')} tone="danger" /> : null}
        <Button
          variant="primary"
          disabled={filterErrors.length > 0}
          onClick={() => {
            if (filterErrors.length > 0) return;
            setAttempt((n) => n + 1);
          }}
        >
          {t('audit.apply_filters')}
        </Button>
      </Stack>
      {state.status === 'loading' ? (
        <Skeleton label={t('generic.loading', { thing: label('nav.platform.audit') })} />
      ) : null}
      {state.status === 'error' ? (
        <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
          {t('generic.try_again')}
        </Button>
      ) : null}
      {state.status === 'ready' && state.entries.length === 0 ? (
        <EmptyState title={t('audit.ad_01_heading')} description={t('audit.ad_01_body')} />
      ) : null}
      {state.status === 'ready' && state.entries.length > 0 ? (
        <Stack gap="3">
          <p>{t('audit.shown', { count: state.entries.length })}</p>
          <DataTable
            widthEm={80}
            caption={label('nav.platform.audit')}
            scrollLabel={t('audit.table_scroll')}
            resultsText={t('audit.shown', { count: state.entries.length })}
            rowId={(row) => row.id}
            rows={state.entries}
            columns={[
              {
                id: 'at',
                priority: 1 as const,
                header: t('audit.col_at'),
                cell: (row) => formatDate(row.at, 'datetime'),
              },
              {
                id: 'actor',
                priority: 1 as const,
                header: t('audit.col_actor'),
                cell: (row) => row.actor?.id ?? t('audit.actor_unknown'),
              },
              { id: 'action', priority: 1 as const, header: t('audit.col_action'), cell: (row) => row.action },
              { id: 'target', priority: 2 as const, header: t('audit.col_target'), cell: (row) => row.target },
              {
                id: 'open',
                priority: 3 as const,
                header: t('audit.col_open'),
                cell: (row) => (
                  <Button variant="ghost" onClick={() => setSelected(row)}>
                    {t('audit.open')}
                  </Button>
                ),
              },
            ]}
          />
          {state.next ? (
            <Button variant="secondary" onClick={() => void load(state.next, true)}>
              {t('audit.load_more')}
            </Button>
          ) : null}
        </Stack>
      ) : null}
      <SidePanel
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={selected ? t('audit.detail_title', { id: selected.id }) : t('audit.detail_title_empty')}
      >
        {selected ? (
          <Stack gap="3">
            <Button
              variant="secondary"
              onClick={async () => {
                await navigator.clipboard.writeText(selected.id);
                announce(t('audit.id_copied'));
              }}
            >
              {t('audit.copy_id')}
            </Button>
            <KeyValueList
              items={[
                { key: 'at', label: t('audit.col_at'), value: formatDate(selected.at, 'datetime') },
                { key: 'actor', label: t('audit.col_actor'), value: selected.actor?.id ?? t('audit.actor_unknown') },
                { key: 'action', label: t('audit.col_action'), value: selected.action },
                { key: 'target', label: t('audit.col_target'), value: selected.target },
                { key: 'outcome', label: t('audit.col_outcome'), value: selected.outcome },
              ]}
            />
            <table>
              <caption>{t('audit.before_after')}</caption>
              <thead>
                <tr>
                  <th>{t('audit.field')}</th>
                  <th>{t('audit.before')}</th>
                  <th>{t('audit.after')}</th>
                </tr>
              </thead>
              <tbody>
                {beforeAfterRows(selected.details).map((row) => {
                  const before = cutValue(row.before ?? '', expanded[`b-${row.field}`] === true);
                  const after = cutValue(row.after ?? '', expanded[`a-${row.field}`] === true);
                  return (
                    <tr key={row.field}>
                      <td>{row.field}</td>
                      <td>
                        {before.text}
                        {before.cut ? (
                          <Button
                            variant="ghost"
                            onClick={() => setExpanded((e) => ({ ...e, [`b-${row.field}`]: true }))}
                          >
                            {t('audit.show_all')}
                          </Button>
                        ) : null}
                      </td>
                      <td>
                        {after.text}
                        {after.cut ? (
                          <Button
                            variant="ghost"
                            onClick={() => setExpanded((e) => ({ ...e, [`a-${row.field}`]: true }))}
                          >
                            {t('audit.show_all')}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Stack>
        ) : null}
      </SidePanel>
    </Stack>
  );
}
