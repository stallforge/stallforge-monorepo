import type { DataColumn } from '../../kit/data-table.tsx';
import { Badge, Button, DataTable, EmptyState, Menu, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import {
  actionsFor,
  type PluginAction,
  type Row,
  reviewPath,
  type Status,
  statusLabelKey,
  statusOf,
  statusTone,
  trustLabelKey,
} from './model.ts';

type Props = {
  rows: readonly Row[];
  permissions: ReadonlySet<string>;
  go: (route: string) => void;
  onOpen: (row: Row) => void;
  onAction: (action: PluginAction, row: Row) => void;
};

export function InstalledTable({ rows, permissions, go, onOpen, onAction }: Props) {
  const t = useT();

  const columns: DataColumn<Row>[] = [
    {
      id: 'name',
      priority: 1 as const,
      header: t('ui.plugins.col.name'),
      cell: (row) => (
        <button type="button" className="ds-link-button" onClick={() => onOpen(row)}>
          {row.display_name}
        </button>
      ),
    },
    {
      id: 'version',
      priority: 2 as const,
      header: t('ui.plugins.col.version'),
      cell: (row) => row.version,
    },
    {
      id: 'status',
      priority: 1 as const,
      header: t('ui.plugins.col.status'),
      cell: (row) => {
        const status = statusOf(row);
        return <Badge tone={statusTone(status)}>{statusLabel(t, status, row)}</Badge>;
      },
    },
    {
      id: 'trust',
      priority: 2 as const,
      header: t('ui.plugins.col.trust'),
      cell: (row) => (
        <Badge tone={row.trust === 'unreviewed' ? 'warning' : 'neutral'}>
          {t(trustLabelKey(row.trust)) /* i18n-dynamic: plugins.pl_01 */}
        </Badge>
      ),
    },
    {
      id: 'permissions',
      priority: 3 as const,
      header: t('ui.plugins.col.permissions'),
      align: 'end',
      cell: (row) => String(row.permission_count),
    },
    {
      id: 'actions',
      priority: 1 as const,
      header: t('ui.plugins.col.actions'),
      cell: (row) => {
        const items = actionsFor(row, permissions).map((action) => ({
          id: action,
          label: actionLabel(t, action),
          danger: action === 'disable' || action === 'detach',
          onSelect: () => {
            if (action === 'update' && row.upgrade) {
              go(
                reviewPath({
                  name: row.name,
                  version: row.upgrade.version,
                  registryId: row.upgrade.registry_id,
                  mode: 'upgrade',
                }),
              );
              return;
            }
            if (action === 'configure') {
              go(`/platform/settings/${encodeURIComponent(row.name)}`);
              return;
            }
            onAction(action, row);
          },
        }));
        if (items.length === 0) return null;
        return (
          <span data-plugin-actions={row.name}>
            <Menu
              label={t('ui.plugins.actions_for', { name: row.display_name })}
              items={items}
              trigger={
                <Button variant="secondary" aria-label={t('ui.plugins.actions_for', { name: row.display_name })}>
                  {t('ui.plugins.col.actions')}
                </Button>
              }
            />
          </span>
        );
      },
    },
  ];

  if (rows.length === 0) {
    return <EmptyState title={t('ui.plugins.empty')} />;
  }

  return (
    <Stack gap="2">
      <DataTable
        caption={t('ui.plugins.table_caption')}
        columns={columns}
        rows={[...rows]}
        rowId={(row) => row.name}
        resultsText={t('ui.plugins.results', { count: rows.length })}
        scrollLabel={t('ui.plugins.table_scroll')}
        widthEm={48}
      />
    </Stack>
  );
}

function statusLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  status: Status,
  row: Row,
): string {
  if (status === 'incompatible') {
    return t('plugins.pl_06_status', { range: row.reason ?? '', version: '' });
  }
  return t(statusLabelKey(status)); // i18n-dynamic: ui.plugins.status.
}

function actionLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  action: PluginAction,
): string {
  switch (action) {
    case 'configure':
      return t('ui.plugins.action.configure');
    case 'update':
      return t('ui.plugins.action.update');
    case 'enable':
      return t('ui.plugins.action.enable');
    case 'disable':
      return t('ui.plugins.action.disable');
    case 'detach':
      return t('ui.plugins.action.detach');
    case 'attach':
      return t('ui.plugins.action.attach');
    case 'delete_data':
      return t('ui.plugins.action.delete_data');
  }
}

/** Return focus to the actions control for a row, or to the table when the row is gone. */
export function focusPluginActions(name: string | null): void {
  if (name) {
    const host = document.querySelector(`[data-plugin-actions="${CSS.escape(name)}"] button`);
    if (host instanceof HTMLElement) {
      host.focus();
      return;
    }
  }
  const table = document.querySelector('.ds-table');
  if (table instanceof HTMLElement) table.focus();
}
