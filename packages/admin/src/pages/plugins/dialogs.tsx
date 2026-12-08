import { formatList } from '../../i18n/format.ts';
import { AlertDialog, Banner, Button, Dialog } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import type { Row } from './model.ts';

export type DialogKind =
  | { kind: 'disable'; row: Row }
  | { kind: 'detach'; row: Row }
  | { kind: 'dependents'; row: Row; dependents: readonly string[] }
  | { kind: 'delete_data'; row: Row }
  | { kind: 'attach_unreviewed'; row: Row; blocked: boolean; checked: boolean }
  | null;

type Props = {
  dialog: DialogKind;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  onUnreviewedChecked?: (value: boolean) => void;
};

export function PluginDialogs({ dialog, onClose, onConfirm, onUnreviewedChecked }: Props) {
  const t = useT();
  if (dialog === null) return null;

  if (dialog.kind === 'dependents') {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t('plugins.pl_21_title', { name: dialog.row.display_name })}
        description={t('plugins.dependents_depend_on_name_detach_them_first', {
          dependents: formatList([...dialog.dependents]),
          name: dialog.row.display_name,
        })}
        actions={
          <Button variant="secondary" onClick={onClose}>
            {t('ui.plugins.cancel')}
          </Button>
        }
      >
        {null}
      </Dialog>
    );
  }

  if (dialog.kind === 'disable') {
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t('plugins.pl_16_title', { name: dialog.row.display_name })}
        description={t('plugins.pl_16_body')}
        confirmLabel={t('plugins.pl_16_confirm')}
        cancelLabel={t('ui.plugins.cancel')}
        onConfirm={onConfirm}
        level={1}
        tone="danger"
      />
    );
  }

  if (dialog.kind === 'detach') {
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t('plugins.pl_21_title', { name: dialog.row.display_name })}
        description={t('plugins.pl_21_body')}
        confirmLabel={t('plugins.pl_21_confirm')}
        cancelLabel={t('ui.plugins.cancel')}
        onConfirm={onConfirm}
        level={1}
        tone="danger"
      />
    );
  }

  if (dialog.kind === 'delete_data') {
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t('plugins.pl_23_title', { name: dialog.row.display_name })}
        description={t('plugins.pl_23_body')}
        confirmLabel={t('plugins.pl_23_confirm')}
        cancelLabel={t('ui.plugins.cancel')}
        onConfirm={onConfirm}
        level={2}
        tone="danger"
        typeToConfirm={{
          text: dialog.row.name,
          label: t('plugins.pl_23_label', { name: dialog.row.name }),
        }}
      />
    );
  }

  if (dialog.kind === 'attach_unreviewed') {
    if (dialog.blocked) {
      return (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          title={t('plugins.pl_03_title')}
          actions={
            <Button variant="secondary" onClick={onClose}>
              {t('ui.plugins.cancel')}
            </Button>
          }
        >
          <Banner title={t('ui.plugins.unreviewed_off')} tone="warning" />
        </Dialog>
      );
    }
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t('plugins.pl_03_title')}
        description={t('plugins.pl_03_body')}
        actions={
          <>
            <Button variant="secondary" onClick={onClose}>
              {t('ui.plugins.cancel')}
            </Button>
            <Button variant="primary" disabled={!dialog.checked} onClick={() => void onConfirm()}>
              {t('ui.plugins.action.attach')}
            </Button>
          </>
        }
      >
        <label className="ds-field">
          <input
            type="checkbox"
            checked={dialog.checked}
            onChange={(event) => onUnreviewedChecked?.(event.currentTarget.checked)}
          />
          <span>{t('plugins.pl_03_checkbox')}</span>
        </label>
      </Dialog>
    );
  }

  return null;
}
