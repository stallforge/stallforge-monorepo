import type { DataColumn } from '../../kit/data-table.tsx';
import { Badge, Button, DataTable, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import type { DirectoryRow } from './model.ts';

type Props = {
  rows: readonly DirectoryRow[];
  canInstall: boolean;
  showRegistry: boolean;
  go: (route: string) => void;
  onOpen: (row: DirectoryRow) => void;
};

export function DirectoryTable({ rows, canInstall, showRegistry, go, onOpen }: Props) {
  const t = useT();

  const columns: DataColumn<DirectoryRow>[] = [
    {
      id: 'name',
      priority: 1 as const,
      header: t('ui.pluginsDirectory.col.name'),
      cell: (row) => (
        <button
          type="button"
          className="ds-link-button"
          data-directory-row={row.key}
          onClick={() => onOpen(row)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              onOpen(row);
            }
          }}
        >
          <span>{row.display_name}</span>
          {row.display_summary ? <span className="ds-text-subtle"> — {row.display_summary}</span> : null}
          {row.installedVersion ? (
            <span className="ds-text-subtle">
              {' '}
              ({t('ui.pluginsDirectory.installed_marker', { version: row.installedVersion })})
            </span>
          ) : null}
        </button>
      ),
    },
    {
      id: 'version',
      priority: 2 as const,
      header: t('ui.pluginsDirectory.col.version'),
      cell: (row) => row.version,
    },
    {
      id: 'license',
      priority: 3 as const,
      header: t('ui.pluginsDirectory.col.license'),
      cell: (row) => row.license || '—',
    },
    {
      id: 'trust',
      priority: 2 as const,
      header: t('ui.pluginsDirectory.col.trust'),
      cell: (row) => (
        <Badge tone={row.trust === 'unreviewed' ? 'warning' : 'neutral'}>
          {t(row.trustLabelKey) /* i18n-dynamic: plugins.pl_01 */}
        </Badge>
      ),
    },
    {
      id: 'compat',
      priority: 2 as const,
      header: t('ui.pluginsDirectory.col.compat'),
      cell: (row) =>
        row.compat.kind === 'compatible' ? (
          <Badge tone="success">{t('ui.pluginsDirectory.compat.compatible')}</Badge>
        ) : (
          <Badge tone="warning">
            {t('ui.pluginsDirectory.compat.incompatible')}
            {row.compat.reason ? ` — ${row.compat.reason}` : ''}
          </Badge>
        ),
    },
  ];

  if (showRegistry) {
    columns.push({
      id: 'registry',
      priority: 3 as const,
      header: t('ui.pluginsDirectory.col.registry'),
      cell: (row) => row.registryLabel ?? row.registry_id,
    });
  }

  if (canInstall) {
    columns.push({
      id: 'install',
      priority: 1 as const,
      header: t('ui.pluginsDirectory.col.install'),
      cell: (row) => (
        <Button
          variant="secondary"
          onClick={() => {
            go(row.installPath);
          }}
        >
          {t('ui.pluginsDirectory.install')}
        </Button>
      ),
    });
  }

  return (
    <Stack gap="2">
      <DataTable
        caption={t('ui.pluginsDirectory.table_caption')}
        columns={columns}
        rows={[...rows]}
        rowId={(row) => row.key}
        resultsText={t('ui.pluginsDirectory.results', { count: rows.length })}
        scrollLabel={t('ui.pluginsDirectory.table_scroll')}
        widthEm={56}
      />
    </Stack>
  );
}
