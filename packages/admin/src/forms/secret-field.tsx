import { useState } from 'react';
import { AlertDialog, Button, Field, Inline } from '../kit/index.ts';
import { useT } from '../shell/use-t.ts';
import type { SecretEdit } from './values.ts';

export type SecretFieldProps = {
  id: string;
  label: string;
  isSet: boolean;
  edit: SecretEdit;
  onChange: (next: SecretEdit) => void;
  disabled: boolean;
  required: boolean;
  error?: string;
};

/** Write-only. There is no control that shows a stored value. Clearing sends null for the key. */
export function SecretField({ id, label, isSet, edit, onChange, disabled, required, error }: SecretFieldProps) {
  const t = useT();
  const [confirmClear, setConfirmClear] = useState(false);
  const state =
    edit.mode === 'clear'
      ? t('settings.secret_cleared')
      : isSet
        ? t('settings.secret_saved')
        : t('settings.secret_not_set');
  return (
    <Field name={id} label={label} error={error} optionalLabel={required ? undefined : t('generic.optional')}>
      <p id={`${id}-state`}>{state}</p>
      {edit.mode === 'replace' ? (
        <Inline gap="2">
          <input
            name={id}
            className="ds-input"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            aria-label={t('settings.secret_new_label', { label })}
            aria-describedby={`${id}-state`}
            value={edit.text}
            onChange={(event) => onChange({ mode: 'replace', text: event.currentTarget.value })}
            disabled={disabled}
          />
          <Button variant="ghost" onClick={() => onChange({ mode: 'unchanged' })} disabled={disabled}>
            {t('settings.secret_keep')}
          </Button>
        </Inline>
      ) : (
        <Inline gap="2">
          <Button variant="secondary" onClick={() => onChange({ mode: 'replace', text: '' })} disabled={disabled}>
            {isSet ? t('settings.secret_replace') : t('settings.secret_set')}
          </Button>
          {isSet && edit.mode === 'unchanged' ? (
            <Button variant="ghost" onClick={() => setConfirmClear(true)} disabled={disabled}>
              {t('settings.secret_clear')}
            </Button>
          ) : null}
          {edit.mode === 'clear' ? (
            <Button variant="ghost" onClick={() => onChange({ mode: 'unchanged' })} disabled={disabled}>
              {t('settings.secret_keep')}
            </Button>
          ) : null}
        </Inline>
      )}
      <AlertDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        level={2}
        tone="danger"
        title={t('settings.secret_clear_title', { label })}
        description={t('settings.secret_clear_body')}
        confirmLabel={t('settings.secret_clear_confirm')}
        cancelLabel={t('generic.cancel')}
        onConfirm={() => {
          onChange({ mode: 'clear' });
          setConfirmClear(false);
        }}
      />
    </Field>
  );
}
