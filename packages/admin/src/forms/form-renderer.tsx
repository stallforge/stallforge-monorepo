import { useEffect, useMemo, useRef } from 'react';
import { Banner, Button, Form, Stack } from '../kit/index.ts';
import { useNavLabel, useT } from '../shell/use-t.ts';
import type { MappedErrors } from './errors.ts';
import { FieldView } from './field-view.tsx';
import type { FormDescription } from './model.ts';
import { canSave, type SaveState } from './save-machine.ts';
import { dirtyIds, type FormState, setRaw, setSecret, valuesForRules } from './values.ts';
import { visibleFields } from './visibility.ts';

export type FormRendererProps = {
  desc: FormDescription;
  state: FormState;
  onState: (next: FormState) => void;
  saveState: SaveState;
  errors: MappedErrors | null;
  onSave: () => void;
  announce: (text: string) => void;
};

/** One generated form: groups by heading, only the visible fields, a summary on top and the save bar at the bottom. */
export function FormRenderer({ desc, state, onState, saveState, errors, onSave, announce }: FormRendererProps) {
  const t = useT();
  const label = useNavLabel();
  const values = useMemo(() => valuesForRules(desc, state), [desc, state]);
  const visible = useMemo(() => visibleFields(desc.fields, values), [desc, values]);
  const dirty = dirtyIds(desc, state).length > 0;
  const disabled = desc.readonly || saveState.status === 'saving' || saveState.status === 'conflict';

  const before = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(visible.map((f) => f.id));
    if (before.current !== null) {
      for (const f of visible) {
        if (!before.current.has(f.id)) announce(t('settings.field_available', { label: label(f.labelKey) }));
      }
    }
    before.current = now;
  }, [visible, announce, t, label]);

  const groups = new Map<string, typeof visible>();
  for (const f of visible) groups.set(f.group ?? '', [...(groups.get(f.group ?? '') ?? []), f]);
  const summary = errors?.summary ?? [];

  return (
    <Form
      summaryTitle={t('settings.summary_title', { count: summary.length })}
      summary={summary}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave(saveState, desc.readonly, dirty)) onSave();
      }}
    >
      {desc.readonly ? <Banner title={t('settings.read_only')} tone="info" /> : null}
      {errors !== null && errors.general.length > 0 ? (
        <Banner title={t('settings.save_failed')} tone="danger">
          {errors.general.join(' ')}
        </Banner>
      ) : null}
      {[...groups.entries()].map(([group, fields]) => (
        <Stack key={group || 'general'} as="fieldset" gap="4">
          <legend>{group === '' ? t('settings.group_general') : label(group)}</legend>
          {fields.map((f) => (
            <FieldView
              key={f.id}
              field={f}
              label={label(f.labelKey)}
              help={f.helpKey === undefined ? undefined : label(f.helpKey)}
              placeholder={f.placeholderKey === undefined ? undefined : label(f.placeholderKey)}
              value={state.raw[f.id] ?? ''}
              secret={{ isSet: desc.secretsSet[f.id] === true, edit: state.secrets[f.id] ?? { mode: 'unchanged' } }}
              errors={errors?.byField ?? {}}
              disabled={disabled}
              optionLabel={label}
              onChange={(v) => onState(setRaw(state, f.id, v))}
              onSecret={(e) => onState(setSecret(state, f.id, e))}
            />
          ))}
        </Stack>
      ))}
      {desc.readonly ? null : (
        <Button
          type="submit"
          variant="primary"
          busy={saveState.status === 'saving'}
          disabled={!canSave(saveState, desc.readonly, dirty) && saveState.status !== 'saving'}
        >
          {saveState.status === 'saving' ? t('settings.saving') : t('settings.save')}
        </Button>
      )}
      {saveState.status === 'offline' ? <p role="status">{t('generic.offline')}</p> : null}
      {saveState.status === 'saved' ? <p role="status">{t('settings.saved')}</p> : null}
    </Form>
  );
}
