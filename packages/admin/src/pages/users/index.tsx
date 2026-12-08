import { useEffect, useMemo, useState } from 'react';
import { formatDate, formatRelative } from '../../i18n/format.ts';
import {
  AlertDialog,
  Badge,
  Banner,
  Button,
  DataTable,
  EmptyState,
  Field,
  Input,
  Menu,
  PageHeader,
  Select,
  Skeleton,
  Stack,
} from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';
import { canDeactivate, filterUsers, mfaChip, readOnlyActions, roleChips, sortUsers, type UserRow } from './model.ts';
import { OneTimePassword } from './one-time-password.tsx';
import { UserEditor } from './user-editor.tsx';

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; users: readonly UserRow[]; meId: string };

type Confirm =
  | null
  | { kind: 'deactivate'; user: UserRow }
  | { kind: 'reactivate'; user: UserRow }
  | { kind: 'sessions'; user: UserRow };

export default function UsersPage({ signal, api, can, announce, go }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'disabled'>('all');
  const [sort, setSort] = useState<{ column: string; direction: 'ascending' | 'descending' }>({
    column: 'display_name',
    direction: 'ascending',
  });
  const [otp, setOtp] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [attempt, setAttempt] = useState(0);
  const writable = !readOnlyActions(can);

  useEffect(() => {
    void attempt;
    setState({ status: 'loading' });
    Promise.all([
      api.get<{ users: UserRow[] }>('/api/users?limit=100', { signal }),
      api.get<{ identity: { id: string } }>('/api/admin/session', { signal }),
    ])
      .then(([list, session]) => setState({ status: 'ready', users: list.users ?? [], meId: session.identity.id }))
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
      });
  }, [api, signal, attempt]);

  const rows = useMemo(() => {
    if (state.status !== 'ready') return [];
    const filtered = filterUsers(state.users, {
      query: q,
      status: status === 'all' ? undefined : status,
    });
    const key = sort.column === 'email' || sort.column === 'last_sign_in_at' ? sort.column : 'display_name';
    return sortUsers(filtered, key, sort.direction === 'ascending' ? 'asc' : 'desc');
  }, [state, q, status, sort]);

  if (state.status === 'loading')
    return <Skeleton label={t('generic.loading', { thing: label('nav.platform.users') })} />;
  if (state.status === 'forbidden' || !can(PERMISSIONS.userRead)) {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: PERMISSIONS.userRead })}
      </Banner>
    );
  }
  if (state.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  async function runConfirm() {
    if (confirm === null || state.status !== 'ready') return;
    try {
      if (confirm.kind === 'sessions') {
        const body = await api.delete<{ revoked: number }>(
          `/api/users/${encodeURIComponent(confirm.user.id)}/sessions`,
          { signal, idempotencyKey: crypto.randomUUID() },
        );
        announce(t('users.sessions_revoked', { count: body.revoked ?? 0 }));
      } else {
        const nextStatus = confirm.kind === 'deactivate' ? 'disabled' : 'active';
        await api.put(
          `/api/users/${encodeURIComponent(confirm.user.id)}`,
          { status: nextStatus },
          { signal, idempotencyKey: crypto.randomUUID() },
        );
        announce(t('generic.saved'));
      }
      setConfirm(null);
      setAttempt((n) => n + 1);
    } catch (error) {
      if (error instanceof ApiError) announce(error.message);
      setConfirm(null);
    }
  }

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader
          title={label('nav.platform.users')}
          actions={
            <Stack gap="2">
              <Button variant="secondary" onClick={() => go('/platform/roles')}>
                {t('users.open_roles')}
              </Button>
              {writable ? (
                <Button variant="primary" onClick={() => setCreating(true)}>
                  {t('users.rl_01_button')}
                </Button>
              ) : null}
            </Stack>
          }
        />
      </div>
      <Input type="search" value={q} onChange={setQ} aria-label={t('users.search_label')} />
      <Field name="user-status" label={t('users.status_label')}>
        <Select
          name="user-status"
          value={status}
          onChange={(value) => setStatus((value as typeof status) ?? 'all')}
          options={[
            { value: 'all', label: t('users.status_all') },
            { value: 'active', label: t('users.status_active') },
            { value: 'disabled', label: t('users.status_disabled') },
          ]}
        />
      </Field>
      {rows.length === 0 ? (
        <EmptyState title={t('users.rl_01_heading')} description={t('users.rl_01_body')} />
      ) : (
        <DataTable
          widthEm={80}
          caption={label('nav.platform.users')}
          scrollLabel={t('users.table_scroll')}
          resultsText={t('users.results', { count: rows.length })}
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
              id: 'display_name',
              priority: 1 as const,
              header: t('users.col_name'),
              sortable: true,
              cell: (row) => row.display_name,
            },
            {
              id: 'email',
              priority: 1 as const,
              header: t('users.col_email'),
              sortable: true,
              cell: (row) => row.email ?? t('users.no_email'),
            },
            {
              id: 'roles',
              priority: 2 as const,
              header: t('users.col_roles'),
              cell: (row) => {
                const chips = roleChips(row);
                return (
                  <span>
                    {chips.shown.join(', ')}
                    {chips.overflow > 0 ? ` +${chips.overflow}` : ''}
                  </span>
                );
              },
            },
            {
              id: 'mfa',
              priority: 2 as const,
              header: t('users.col_mfa'),
              cell: (row) => {
                const chip = mfaChip(row);
                const mfaLabel =
                  chip === 'enabled'
                    ? t('users.mfa_enabled')
                    : chip === 'required_not_enrolled'
                      ? t('users.mfa_required_not_enrolled')
                      : t('users.mfa_off');
                return (
                  <Badge
                    tone={chip === 'enabled' ? 'success' : chip === 'required_not_enrolled' ? 'warning' : 'neutral'}
                  >
                    {mfaLabel}
                  </Badge>
                );
              },
            },
            {
              id: 'last_sign_in_at',
              priority: 3 as const,
              header: t('users.col_last_sign_in'),
              sortable: true,
              cell: (row) =>
                row.last_sign_in_at ? (
                  <span title={formatDate(row.last_sign_in_at, 'datetime')}>{formatRelative(row.last_sign_in_at)}</span>
                ) : (
                  t('users.never_signed_in')
                ),
            },
            {
              id: 'status',
              priority: 2 as const,
              header: t('users.col_status'),
              cell: (row) => (
                <Badge tone={row.status === 'active' ? 'success' : 'neutral'}>
                  {row.status === 'active' ? t('users.status_active') : t('users.status_disabled')}
                </Badge>
              ),
            },
            {
              id: 'actions',
              priority: 3 as const,
              header: t('users.col_actions'),
              cell: (row) => {
                if (!writable) return null;
                const items = [];
                const own = canDeactivate(row, { id: state.meId });
                if (row.status === 'active' && own.ok) {
                  items.push({
                    id: 'deactivate',
                    label: t('users.deactivate'),
                    danger: true,
                    onSelect: () => setConfirm({ kind: 'deactivate', user: row }),
                  });
                }
                if (row.status === 'disabled') {
                  items.push({
                    id: 'reactivate',
                    label: t('users.reactivate'),
                    onSelect: () => setConfirm({ kind: 'reactivate', user: row }),
                  });
                }
                items.push({
                  id: 'sessions',
                  label: t('users.end_sessions'),
                  onSelect: () => setConfirm({ kind: 'sessions', user: row }),
                });
                return (
                  <Menu
                    label={t('users.row_menu', { name: row.display_name })}
                    trigger={<Button variant="ghost">{t('users.actions')}</Button>}
                    items={items}
                  />
                );
              },
            },
          ]}
        />
      )}
      {creating ? (
        <UserEditor
          api={api}
          signal={signal}
          can={can}
          onClose={() => setCreating(false)}
          onCreated={(password) => {
            setCreating(false);
            setOtp(password);
            setAttempt((n) => n + 1);
          }}
        />
      ) : null}
      {otp !== null ? <OneTimePassword value={otp} onClose={() => setOtp(null)} /> : null}
      {confirm ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
          title={
            confirm.kind === 'sessions'
              ? t('users.end_sessions_title', { name: confirm.user.display_name })
              : confirm.kind === 'deactivate'
                ? t('users.deactivate_title', { name: confirm.user.display_name })
                : t('users.reactivate_title', { name: confirm.user.display_name })
          }
          description={
            confirm.kind === 'sessions'
              ? t('users.end_sessions_body', { name: confirm.user.display_name, n: confirm.user.sessions })
              : confirm.kind === 'deactivate'
                ? t('users.deactivate_body', { name: confirm.user.display_name })
                : t('users.reactivate_body', { name: confirm.user.display_name })
          }
          confirmLabel={t('users.confirm')}
          cancelLabel={t('users.cancel')}
          level={1}
          tone={confirm.kind === 'deactivate' ? 'danger' : 'default'}
          onConfirm={() => void runConfirm()}
        />
      ) : null}
    </Stack>
  );
}
