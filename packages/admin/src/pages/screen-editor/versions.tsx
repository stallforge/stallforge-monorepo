import { formatDate, formatRelative } from '../../i18n/format.ts';
import { Button } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import { newestFirst, type Version } from './model.ts';

export function Versions({
  versions,
  onRestore,
  canRestore,
}: {
  versions: Version[];
  onRestore: (version: number) => void;
  canRestore: boolean;
}) {
  const t = useT();
  const ordered = newestFirst(versions);
  return (
    <table className="sf-screen-versions">
      <caption>{t('screens.versions_caption')}</caption>
      <thead>
        <tr>
          <th>{t('screens.version_number')}</th>
          <th>{t('screens.version_author')}</th>
          <th>{t('screens.version_when')}</th>
          <th>{t('screens.version_note')}</th>
          {canRestore ? <th>{t('screens.version_actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {ordered.map((v) => (
          <tr key={v.version}>
            <td>{v.version}</td>
            <td>{v.published_by}</td>
            <td title={formatDate(v.published_at)}>{formatRelative(v.published_at)}</td>
            <td>{v.note ?? ''}</td>
            {canRestore ? (
              <td>
                <Button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined' && window.confirm(t('screens.restore_body', { n: v.version }))) {
                      onRestore(v.version);
                    }
                  }}
                >
                  {t('screens.restore')}
                </Button>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
