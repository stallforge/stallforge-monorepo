import { useState } from 'react';
import { Button, Field, Inline } from '../kit/index.ts';
import { useT } from '../shell/use-t.ts';
import { formatJson, MAX_JSON_BYTES, parseJson } from './values.ts';

export type JsonFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (text: string) => void;
  disabled: boolean;
  required: boolean;
  error?: string;
};

/** A monospaced textarea. The text is parsed, never evaluated, and the saved value is the parsed value. */
export function JsonField({ id, label, value, onChange, disabled, required, error }: JsonFieldProps) {
  const t = useT();
  const [local, setLocal] = useState<string | undefined>(undefined);
  const check = (text: string) => {
    const parsed = text.trim() === '' ? { ok: true as const } : parseJson(text);
    if (parsed.ok) return setLocal(undefined);
    setLocal(
      parsed.reason === 'json_too_large'
        ? t('settings.local.json_too_large', { kb: MAX_JSON_BYTES / 1024 })
        : parsed.line === undefined
          ? t('settings.local.json_invalid_nopos')
          : t('settings.local.json_invalid', { line: parsed.line, column: parsed.column ?? 1 }),
    );
  };
  return (
    <Field name={id} label={label} error={error ?? local} optionalLabel={required ? undefined : t('generic.optional')}>
      <textarea
        name={id}
        className="ds-input ds-textarea ds-mono"
        spellCheck={false}
        rows={10}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.currentTarget.value);
          if (local !== undefined) check(event.currentTarget.value);
        }}
        onBlur={(event) => check(event.currentTarget.value)}
      />
      <Inline gap="2">
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => {
            const f = formatJson(value);
            if (f.ok) {
              onChange(f.text);
              setLocal(undefined);
            } else check(value);
          }}
        >
          {t('settings.json_format')}
        </Button>
      </Inline>
    </Field>
  );
}
