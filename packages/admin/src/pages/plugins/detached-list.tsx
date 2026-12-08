import { formatDate } from '../../i18n/format.ts';
import { Button, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import { actionsFor, type Row } from './model.ts';

type Props = {
  rows: readonly Row[];
  permissions: ReadonlySet<string>;
  onAttach: (row: Row) => void;
  onDeleteData: (row: Row) => void;
};

export function DetachedList({ rows, permissions, onAttach, onDeleteData }: Props) {
  const t = useT();
  if (rows.length === 0) return null;

  return (
    <Stack gap="3">
      <h2>{t('ui.plugins.detached_heading')}</h2>
      <ul className="ds-list">
        {rows.map((row) => {
          const actions = actionsFor(row, permissions, { detachedList: true });
          return (
            <li key={row.name}>
              <Stack gap="2">
                <div>
                  <strong>{row.display_name}</strong>
                  <div>{t('ui.plugins.detached_version', { version: row.version })}</div>
                  {row.installed_at ? (
                    <div>{t('ui.plugins.detached_at', { date: formatDate(row.installed_at) })}</div>
                  ) : null}
                </div>
                <div className="ds-inline">
                  {actions.includes('attach') ? (
                    <Button variant="secondary" onClick={() => onAttach(row)}>
                      {t('ui.plugins.action.attach')}
                    </Button>
                  ) : null}
                  {actions.includes('delete_data') ? (
                    <Button variant="danger" onClick={() => onDeleteData(row)}>
                      {t('ui.plugins.action.delete_data')}
                    </Button>
                  ) : null}
                </div>
              </Stack>
            </li>
          );
        })}
      </ul>
    </Stack>
  );
}
