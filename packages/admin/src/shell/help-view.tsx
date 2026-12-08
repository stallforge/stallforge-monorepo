import { Dialog, Kbd } from '../kit/index.ts';
import { BINDINGS, helpRows } from './keymap.ts';
import { useT } from './use-t.ts';

/** Every row comes from the keymap table, so the list cannot drift from what the keys do. */
export function HelpView({
  open,
  platform,
  shortcuts,
  preferencesHref,
  onClose,
}: {
  open: boolean;
  platform: string;
  shortcuts: boolean;
  preferencesHref?: string;
  onClose: () => void;
}) {
  const t = useT();
  const rows = helpRows(BINDINGS, platform).filter((row) => shortcuts || row.kind === 'always');
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t('shell.help_title')}
    >
      {shortcuts ? null : (
        <p>
          {t('shell.shortcuts_off')}{' '}
          {preferencesHref === undefined ? null : <a href={preferencesHref}>{t('shell.shortcuts_preferences_link')}</a>}
        </p>
      )}
      <dl>
        {rows.map((row) => (
          <div key={row.id}>
            <dt>
              {row.keys.map((k, i) => (
                <span key={k}>
                  {i > 0 ? ` ${t('shell.then')} ` : null}
                  <Kbd>{k}</Kbd>
                </span>
              ))}
            </dt>
            <dd>{t(row.helpKey)}</dd> {/* i18n-dynamic: shell.shortcut_ */}
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
// The row key is read from the keymap table, so the call line carries the scanner marker for the `shell.shortcut_` prefix.
