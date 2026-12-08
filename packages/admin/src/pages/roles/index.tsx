import { useEffect, useMemo, useState } from 'react';
import { Badge, Banner, Button, DataTable, EmptyState, Input, PageHeader, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';
import { canDelete, filterRoles, mfaState, type RoleRow, sortRoles } from './model.ts';

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; roles: readonly RoleRow[] };

export default function RolesPage({ signal, api, can, href, go }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ column: string; direction: 'ascending' | 'descending' }>({
    column: 'name',
    direction: 'ascending',
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    void attempt;
    setState({ status: 'loading' });
    api
      .get<{ roles: RoleRow[] }>('/api/roles', { signal })
      .then((body) => setState({ status: 'ready', roles: body.roles ?? [] }))
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
      });
  }, [api, signal, attempt]);

  const rows = useMemo(() => {
    if (state.status !== 'ready') return [];
    const filtered = filterRoles(state.roles, q);
    const key = sort.column === 'user_count' ? 'user_count' : 'name';
    return sortRoles(filtered, key, sort.direction === 'ascending' ? 'asc' : 'desc');
  }, [state, q, sort]);

  if (state.status === 'loading')
    return <Skeleton label={t('generic.loading', { thing: label('nav.platform.roles') })} />;
  if (state.status === 'forbidden' || !can(PERMISSIONS.roleRead)) {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: PERMISSIONS.roleRead })}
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
          title={label('nav.platform.roles')}
          description={t('roles.page_body')}
          actions={
            <Button variant="secondary" onClick={() => go('/platform/users')}>
              {t('roles.open_users')}
            </Button>
          }
        />
      </div>
      <Input
        type="search"
        value={q}
        onChange={setQ}
        placeholder={t('roles.search_placeholder')}
        aria-label={t('roles.search_label')}
      />
      {rows.length === 0 ? (
        <EmptyState title={t('roles.empty_title')} description={t('roles.empty_body')} />
      ) : (
        <DataTable
          widthEm={80}
          caption={label('nav.platform.roles')}
          scrollLabel={t('roles.table_scroll')}
          resultsText={t('roles.results', { count: rows.length })}
          rowId={(row) => row.id}
          sort={sort}
          onSort={(column) =>
            setSort((prev) => ({
              column,
              direction: prev.column === column && prev.direction === 'ascending' ? 'descending' : 'ascending',
            }))
          }
          rows={rows}
          columns={[
            {
              id: 'name',
              priority: 1 as const,
              header: t('roles.col_name'),
              sortable: true,
              cell: (row) => (
                <a
                  href={href(`/platform/roles/${row.id}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    go(`/platform/roles/${row.id}`);
                  }}
                >
                  {row.name}
                  {row.is_system ? <Badge tone="neutral">{t('roles.system_badge')}</Badge> : null}
                </a>
              ),
            },
            {
              id: 'user_count',
              priority: 2 as const,
              header: t('roles.col_users'),
              sortable: true,
              align: 'end',
              cell: (row) => String(row.user_count),
            },
            {
              id: 'mfa',
              priority: 2 as const,
              header: t('roles.col_mfa'),
              cell: (row) =>
                mfaState(row) === 'required' ? (
                  <Badge tone="warning">{t('roles.mfa_required')}</Badge>
                ) : (
                  <Badge tone="neutral">{t('roles.mfa_optional')}</Badge>
                ),
            },
            {
              id: 'actions',
              priority: 3 as const,
              header: t('roles.col_actions'),
              cell: (row) =>
                canDelete(row) && can(PERMISSIONS.roleWrite) ? (
                  <span>{t('roles.can_delete')}</span>
                ) : (
                  <span>{t('roles.locked_row')}</span>
                ),
            },
          ]}
        />
      )}
    </Stack>
  );
}
