import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { CheckboxGroup as BaseCheckboxGroup } from '@base-ui/react/checkbox-group';
import { Combobox as BaseCombobox } from '@base-ui/react/combobox';
import { Field as BaseField } from '@base-ui/react/field';
import { Fieldset as BaseFieldset } from '@base-ui/react/fieldset';
import { Form as BaseForm } from '@base-ui/react/form';
import { Input as BaseInput } from '@base-ui/react/input';
import { NumberField } from '@base-ui/react/number-field';
import { OTPField } from '@base-ui/react/otp-field';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { fieldDomId, type SummaryEntry } from './logic/error-summary.ts';
import { formatMoney, parseMoney } from './logic/money.ts';

export type FieldProps = {
  name: string;
  label: string;
  description?: string;
  error?: string;
  optionalLabel?: string;
  children: ReactNode;
};

export function Field({ name, label, description, error, optionalLabel, children }: FieldProps) {
  return (
    <BaseField.Root name={name} invalid={error !== undefined} className="ds-field" id={fieldDomId(name)}>
      <BaseField.Label className="ds-field-label">
        {label}
        {optionalLabel === undefined ? null : <span className="ds-field-optional"> {optionalLabel}</span>}
      </BaseField.Label>
      {children}
      {error === undefined ? (
        description === undefined ? null : (
          <BaseField.Description className="ds-field-help">{description}</BaseField.Description>
        )
      ) : (
        <BaseField.Error match className="ds-field-error">
          <span aria-hidden="true" className="ds-field-error-mark" />
          {error}
        </BaseField.Error>
      )}
    </BaseField.Root>
  );
}

export type FormErrorSummaryProps = {
  title: string;
  entries: readonly SummaryEntry[];
  ref?: React.Ref<HTMLDivElement>;
};

export function FormErrorSummary({ title, entries, ref }: FormErrorSummaryProps) {
  return (
    <div ref={ref} role="alert" tabIndex={-1} className="ds-form-summary">
      <h2 className="ds-form-summary-title">{title}</h2>
      <ul>
        {entries.map((entry) => (
          <li key={`${entry.id}-${entry.message}`}>
            <a href={`#${entry.id}`}>
              {entry.label}
              {entry.row === undefined ? null : ` (${entry.row})`}: {entry.message}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export type FormProps = {
  summaryTitle: string;
  summary: readonly SummaryEntry[];
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
};

export function Form({ summaryTitle, summary, onSubmit, children }: FormProps) {
  const summaryRef = useRef<HTMLDivElement>(null);
  const [attempts, setAttempts] = useState(0);
  useEffect(() => {
    if (attempts > 0 && summary.length > 0) summaryRef.current?.focus();
  }, [attempts, summary]);
  return (
    <BaseForm
      noValidate
      className="ds-form"
      onSubmit={(event) => {
        setAttempts((n) => n + 1);
        onSubmit(event);
      }}
    >
      {summary.length === 0 ? null : <FormErrorSummary ref={summaryRef} title={summaryTitle} entries={summary} />}
      {children}
    </BaseForm>
  );
}

export type FieldsetProps = { legend: string; children: ReactNode };

export function Fieldset({ legend, children }: FieldsetProps) {
  return (
    <BaseFieldset.Root className="ds-fieldset">
      <BaseFieldset.Legend className="ds-fieldset-legend">{legend}</BaseFieldset.Legend>
      {children}
    </BaseFieldset.Root>
  );
}

export type InputProps = {
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  type?: 'text' | 'email' | 'search' | 'url' | 'tel' | 'password';
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  autoComplete?: string;
  spellCheck?: boolean;
  'aria-label'?: string;
};

export function Input({ onChange, ...rest }: InputProps) {
  return <BaseInput {...rest} className="ds-input" onChange={(event) => onChange?.(event.currentTarget.value)} />;
}

export type TextareaProps = {
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  rows?: number;
};

export function Textarea({ onChange, rows = 4, ...rest }: TextareaProps) {
  return (
    <textarea
      {...rest}
      rows={rows}
      className="ds-input ds-textarea"
      onChange={(event) => onChange?.(event.currentTarget.value)}
    />
  );
}

export type PasswordInputProps = InputProps & {
  showLabel: string;
  hideLabel: string;
};

export function PasswordInput({ showLabel, hideLabel, ...rest }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="ds-password">
      <BaseInput
        {...rest}
        type={visible ? 'text' : 'password'}
        className="ds-input"
        onChange={(event) => rest.onChange?.(event.currentTarget.value)}
      />
      <button type="button" className="ds-password-toggle" onClick={() => setVisible((v) => !v)}>
        {visible ? hideLabel : showLabel}
      </button>
    </div>
  );
}

export type NumberInputProps = {
  name?: string;
  value?: number | null;
  onChange?: (value: number | null) => void;
  disabled?: boolean;
  min?: number;
  max?: number;
};

export function NumberInput({ name, value, onChange, disabled, min, max }: NumberInputProps) {
  return (
    <NumberField.Root
      name={name}
      value={value ?? null}
      onValueChange={(next) => onChange?.(next)}
      disabled={disabled}
      min={min}
      max={max}
      className="ds-number"
    >
      <NumberField.Group>
        <NumberField.Decrement className="ds-number-step" />
        <NumberField.Input className="ds-input" />
        <NumberField.Increment className="ds-number-step" />
      </NumberField.Group>
    </NumberField.Root>
  );
}

export type MoneyInputProps = {
  name?: string;
  currency: string;
  minor?: number;
  onChange?: (minor: number | null, reason?: string) => void;
  disabled?: boolean;
};

export function MoneyInput({ name, currency, minor, onChange, disabled }: MoneyInputProps) {
  const display =
    minor === undefined ? '' : formatMoney(minor, currency, { display: 'code' }).replace(/^[A-Z]{3}\s*/, '');
  return (
    <BaseInput
      name={name}
      className="ds-input ds-money"
      disabled={disabled}
      defaultValue={display}
      inputMode="decimal"
      onChange={(event) => {
        const parsed = parseMoney(event.currentTarget.value, currency);
        if (parsed.ok) onChange?.(parsed.minor);
        else onChange?.(null, parsed.reason);
      }}
    />
  );
}

export type OtpInputProps = {
  name: string;
  value: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
  length?: number;
  disabled?: boolean;
  label: string;
  cellLabel: (position: number, total: number) => string;
};

export function OtpInput({ name, value, onChange, onComplete, length = 6, disabled, label, cellLabel }: OtpInputProps) {
  return (
    <OTPField.Root
      name={name}
      length={length}
      value={value}
      onValueChange={onChange}
      onValueComplete={onComplete}
      validationType="numeric"
      autoComplete="one-time-code"
      disabled={disabled}
      aria-label={label}
      className="ds-otp"
    >
      {Array.from({ length }, (_, index) => {
        const nameForCell = cellLabel(index + 1, length);
        return <OTPField.Input key={nameForCell} aria-label={nameForCell} className="ds-otp-cell" />;
      })}
    </OTPField.Root>
  );
}

export type SelectOption = { value: string; label: string };

export type SelectProps = {
  name?: string;
  value?: string | null;
  onChange?: (value: string | null) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  disabled?: boolean;
};

export function Select({ name, value, onChange, options, placeholder, disabled }: SelectProps) {
  return (
    <BaseSelect.Root name={name} value={value} onValueChange={(next) => onChange?.(next)} disabled={disabled}>
      <BaseSelect.Trigger className="ds-select-trigger">
        <BaseSelect.Value placeholder={placeholder} />
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner className="ds-select-positioner">
          <BaseSelect.Popup className="ds-select-popup">
            {options.map((option) => (
              <BaseSelect.Item key={option.value} value={option.value} className="ds-select-item">
                <BaseSelect.ItemText>{option.label}</BaseSelect.ItemText>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

export type ComboboxProps = {
  name?: string;
  value?: string | null;
  onChange?: (value: string | null) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  disabled?: boolean;
};

export function Combobox({ name, value, onChange, options, placeholder, disabled }: ComboboxProps) {
  return (
    <BaseCombobox.Root name={name} value={value} onValueChange={(next) => onChange?.(next)} disabled={disabled}>
      <BaseCombobox.Input className="ds-input" placeholder={placeholder} />
      <BaseCombobox.Portal>
        <BaseCombobox.Positioner className="ds-select-positioner">
          <BaseCombobox.Popup className="ds-select-popup">
            {options.map((option) => (
              <BaseCombobox.Item key={option.value} value={option.value} className="ds-select-item">
                {option.label}
              </BaseCombobox.Item>
            ))}
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  );
}

export type CheckboxProps = {
  name?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
};

export function Checkbox({ name, checked, defaultChecked, onChange, label, disabled }: CheckboxProps) {
  const id = useId();
  return (
    <label className="ds-check" htmlFor={id}>
      <BaseCheckbox.Root
        id={id}
        name={name}
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        className="ds-check-control"
        onCheckedChange={(next) => onChange?.(next)}
      >
        <BaseCheckbox.Indicator className="ds-check-indicator" />
      </BaseCheckbox.Root>
      <span>{label}</span>
    </label>
  );
}

export type CheckboxGroupProps = {
  value?: string[];
  onChange?: (value: string[]) => void;
  children: ReactNode;
};

export function CheckboxGroup({ value, onChange, children }: CheckboxGroupProps) {
  return (
    <BaseCheckboxGroup value={value} onValueChange={(next) => onChange?.(next)} className="ds-check-group">
      {children}
    </BaseCheckboxGroup>
  );
}

export type RadioGroupProps = {
  name?: string;
  value?: string;
  onChange?: (value: string) => void;
  options: readonly SelectOption[];
  disabled?: boolean;
};

export function RadioGroup({ name, value, onChange, options, disabled }: RadioGroupProps) {
  const groupId = useId();
  return (
    <BaseRadioGroup
      name={name}
      value={value}
      onValueChange={(next) => {
        if (typeof next === 'string') onChange?.(next);
      }}
      disabled={disabled}
      className="ds-radio-group"
    >
      {options.map((option) => {
        const id = `${groupId}-${option.value}`;
        return (
          <label key={option.value} className="ds-check" htmlFor={id}>
            <Radio.Root id={id} value={option.value} className="ds-radio-control">
              <Radio.Indicator className="ds-radio-indicator" />
            </Radio.Root>
            <span>{option.label}</span>
          </label>
        );
      })}
    </BaseRadioGroup>
  );
}

export type SwitchProps = {
  name?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
};

export function Switch({ name, checked, defaultChecked, onChange, label, disabled }: SwitchProps) {
  const id = useId();
  return (
    <label className="ds-switch" htmlFor={id}>
      <BaseSwitch.Root
        id={id}
        name={name}
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        className="ds-switch-control"
        onCheckedChange={(next) => onChange?.(next)}
      >
        <BaseSwitch.Thumb className="ds-switch-thumb" />
      </BaseSwitch.Root>
      <span>{label}</span>
    </label>
  );
}
