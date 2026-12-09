import { formatDate } from '../../i18n/format.ts';
import type { DataColumn } from '../../kit/data-table.tsx';
import { Badge, Button, DataTable, Menu, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import {
  actionsFor,
  fingerprintGroups,
  hostOf,
  type RegistryAction,
  type RegistryRow,
  stateLabelKey,
} from './model.ts';

type Props = {
  rows: readonly RegistryRow[];
  permissions: ReadonlySet<string>;
  onAction: (action: RegistryAction, row: RegistryRow) => void;
};

export function RegistriesTable({ rows, permissions, onAction }: Props) {
  const t = useT();

  const columns: DataColumn<RegistryRow>[] = [
    {
      id: 'name',
      priority: 1 as const,
      header: t('ui.pluginsRegistries.col.name'),
      cell: (row) => row.name,
    },
    {
      id: 'host',
      priority: 2 as const,
      header: t('ui.pluginsRegistries.col.host'),
      cell: (row) => hostOf(row.url),
    },
    {
      id: 'state',
      priority: 1 as const,
      header: t('ui.pluginsRegistries.col.state'),
      cell: (row) => (
        <Badge tone={row.state.status === 'ok' ? 'success' : 'warning'}>
          {t(stateLabelKey(row.state)) /* i18n-dynamic: ui.pluginsRegistries.state. */}
        </Badge>
      ),
    },
    {
      id: 'version',
      priority: 3 as const,
      header: t('ui.pluginsRegistries.col.version'),
      cell: (row) => (row.state.index_version == null ? '—' : String(row.state.index_version)),
    },
    {
      id: 'expires',
      priority: 3 as const,
      header: t('ui.pluginsRegistries.col.expires'),
      cell: (row) => (row.state.expires_at ? formatDate(row.state.expires_at) : '—'),
    },
    {
      id: 'fingerprint',
      priority: 3 as const,
      header: t('ui.pluginsRegistries.col.fingerprint'),
      cell: (row) => {
        if (row.kind === 'official' || !row.root_fingerprint) return '—';
        return fingerprintGroups(row.root_fingerprint).join(' ');
      },
    },
    {
      id: 'actions',
      priority: 1 as const,
      header: t('ui.pluginsRegistries.col.actions'),
      cell: (row) => {
        const items = actionsFor(row, permissions).map((action) => ({
          id: action,
          label: actionLabel(t, action),
          danger: action === 'remove' || action === 'disable',
          onSelect: () => onAction(action, row),
        }));
        if (items.length === 0) return null;
        return (
          <span data-registry-actions={row.id}>
            <Menu
              label={t('ui.pluginsRegistries.actions_for', { name: row.name })}
              items={items}
              trigger={
                <Button variant="secondary" aria-label={t('ui.pluginsRegistries.actions_for', { name: row.name })}>
                  {t('ui.pluginsRegistries.col.actions')}
                </Button>
              }
            />
          </span>
        );
      },
    },
  ];

  return (
    <Stack gap="2">
      <DataTable
        caption={t('ui.pluginsRegistries.table_caption')}
        columns={columns}
        rows={[...rows]}
        rowId={(row) => row.id}
        resultsText={t('ui.pluginsRegistries.results', { count: rows.length })}
        scrollLabel={t('ui.pluginsRegistries.table_scroll')}
        widthEm={56}
      />
    </Stack>
  );
}

function actionLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  action: RegistryAction,
): string {
  switch (action) {
    case 'refresh':
      return t('ui.pluginsRegistries.action.refresh');
    case 'enable':
      return t('ui.pluginsRegistries.action.enable');
    case 'disable':
      return t('ui.pluginsRegistries.action.disable');
    case 'change_address':
      return t('ui.pluginsRegistries.action.change_address');
    case 'remove':
      return t('ui.pluginsRegistries.action.remove');
  }
}
