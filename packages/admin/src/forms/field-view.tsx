import { useRef } from 'react';
import { Button, Field, IconButton, Inline, RadioGroup, Select, Stack, Switch, Textarea } from '../kit/index.ts';
import { useT } from '../shell/use-t.ts';
import { JsonField } from './json-field.tsx';
import type { FormField } from './model.ts';
import { SecretField } from './secret-field.tsx';
import type { Raw, SecretEdit } from './values.ts';

export const ENUM_RADIO_LIMIT = 6;
const DEFAULT_LIST_CAP = 100;

export type FieldViewProps = {
  field: FormField;
  label: string;
  help?: string;
  placeholder?: string;
  value: Raw;
  secret: { isSet: boolean; edit: SecretEdit };
  errors: Readonly<Record<string, readonly string[]>>;
  disabled: boolean;
  onChange: (value: Raw) => void;
  onSecret: (edit: SecretEdit) => void;
  optionLabel: (labelKey: string) => string;
};

export function FieldView(p: FieldViewProps) {
  const t = useT();
  const { field } = p;
  const error = p.errors[field.id]?.join(' ');
  const optional = field.required ? undefined : t('generic.optional');
  if (field.unsupported) {
    return (
      <Field name={field.id} label={p.label}>
        <p>{t('settings.unsupported')}</p>
      </Field>
    );
  }
  switch (field.kind) {
    case 'secret':
      return (
        <SecretField
          id={field.id}
          label={p.label}
          isSet={p.secret.isSet}
          edit={p.secret.edit}
          onChange={p.onSecret}
          disabled={p.disabled}
          required={field.required}
          error={error}
        />
      );
    case 'json':
      return (
        <JsonField
          id={field.id}
          label={p.label}
          value={String(p.value)}
          onChange={p.onChange}
          disabled={p.disabled}
          required={field.required}
          error={error}
        />
      );
    case 'boolean':
      return (
        <Field name={field.id} label={p.label} description={p.help} error={error}>
          <Switch
            name={field.id}
            checked={p.value === true}
            onChange={(checked) => p.onChange(checked)}
            label={p.label}
            disabled={p.disabled}
          />
        </Field>
      );
    case 'enum': {
      const options = (field.options ?? []).map((o) => ({ value: o.value, label: p.optionLabel(o.labelKey) }));
      return (
        <Field name={field.id} label={p.label} description={p.help} error={error} optionalLabel={optional}>
          {options.length > ENUM_RADIO_LIMIT ? (
            <Select
              name={field.id}
              value={String(p.value)}
              onChange={(value) => p.onChange(value ?? '')}
              options={options}
              disabled={p.disabled}
            />
          ) : (
            <RadioGroup
              name={field.id}
              value={String(p.value)}
              onChange={(value) => p.onChange(value)}
              options={options}
              disabled={p.disabled}
            />
          )}
        </Field>
      );
    }
    case 'text':
      return (
        <Field name={field.id} label={p.label} description={p.help} error={error} optionalLabel={optional}>
          <Textarea
            name={field.id}
            rows={4}
            value={String(p.value)}
            onChange={(value) => p.onChange(value)}
            disabled={p.disabled}
          />
        </Field>
      );
    case 'list':
      return <ListField {...p} error={error} optional={optional} />;
    default: {
      const currency =
        field.kind === 'money' && typeof field.constraints.currency === 'string'
          ? field.constraints.currency
          : undefined;
      const inputMode =
        field.kind === 'integer'
          ? 'numeric'
          : field.kind === 'number' || field.kind === 'money'
            ? 'decimal'
            : undefined;
      return (
        <Field name={field.id} label={p.label} description={p.help} error={error} optionalLabel={optional}>
          <Inline gap="2">
            <input
              name={field.id}
              className="ds-input"
              type={field.kind === 'url' ? 'url' : 'text'}
              inputMode={inputMode}
              value={String(p.value)}
              onChange={(event) => p.onChange(event.currentTarget.value)}
              disabled={p.disabled}
              placeholder={p.placeholder}
            />
            {currency === undefined ? null : <span aria-hidden="true">{currency}</span>}
          </Inline>
        </Field>
      );
    }
  }
}

function ListField(p: FieldViewProps & { optional?: string; error?: string }) {
  const t = useT();
  const items = Array.isArray(p.value) ? (p.value as readonly string[]) : [];
  const cap = typeof p.field.constraints.maxItems === 'number' ? p.field.constraints.maxItems : DEFAULT_LIST_CAP;
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const set = (next: string[], focusAt?: number) => {
    p.onChange(next);
    if (focusAt !== undefined) requestAnimationFrame(() => refs.current[focusAt]?.focus());
  };
  const move = (from: number, to: number) => {
    const next = [...items];
    const moved = next.splice(from, 1)[0];
    if (moved === undefined) return;
    next.splice(to, 0, moved);
    set(next, to);
  };
  return (
    <Field name={p.field.id} label={p.label} description={p.help} error={p.error} optionalLabel={p.optional}>
      <Stack gap="2" as="ul">
        {items.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: ordered string rows have no stable id; index is the move/remove identity
          <li key={`${p.field.id}:${i}`}>
            <Inline gap="2">
              <input
                ref={(el) => {
                  refs.current[i] = el;
                }}
                className="ds-input"
                name={`${p.field.id}.${i}`}
                aria-label={t('settings.list_item', { label: p.label, n: i + 1 })}
                value={item}
                disabled={p.disabled}
                onChange={(event) => set(items.map((x, j) => (j === i ? event.currentTarget.value : x)))}
                aria-invalid={p.errors[`${p.field.id}.${i}`] === undefined ? undefined : true}
              />
              <IconButton
                label={t('settings.list_up', { n: i + 1 })}
                icon="↑"
                disabled={p.disabled || i === 0}
                onClick={() => move(i, i - 1)}
              />
              <IconButton
                label={t('settings.list_down', { n: i + 1 })}
                icon="↓"
                disabled={p.disabled || i === items.length - 1}
                onClick={() => move(i, i + 1)}
              />
              <IconButton
                label={t('settings.list_remove', { n: i + 1 })}
                icon="×"
                disabled={p.disabled}
                onClick={() =>
                  set(
                    items.filter((_, j) => j !== i),
                    Math.max(0, i - 1),
                  )
                }
              />
            </Inline>
            {p.errors[`${p.field.id}.${i}`]?.map((m) => (
              <p key={m} role="alert">
                {m}
              </p>
            ))}
          </li>
        ))}
      </Stack>
      <Button
        variant="secondary"
        disabled={p.disabled || items.length >= cap}
        onClick={() => set([...items, ''], items.length)}
      >
        {t('settings.list_add')}
      </Button>
    </Field>
  );
}
