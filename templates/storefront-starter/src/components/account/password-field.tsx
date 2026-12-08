'use client';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { copy } from '../../copy/account.ts';

export type Item = { id: string; text: string };

/** The summary takes focus when errors appear and links to each field. */
export function ErrorSummary({ items, version }: { items: Item[]; version: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the submit identity so focus returns after every failed submit
  useEffect(() => {
    if (items.length > 0) ref.current?.focus();
  }, [items.length, version]);
  if (items.length === 0) return null;
  return (
    <div ref={ref} tabIndex={-1} role="alert" className="error-summary">
      <h2>{copy.summaryTitle}</h2>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a href={`#${item.id}`}>{item.text}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Field(props: {
  name: string;
  label: string;
  autoComplete: string;
  type?: 'text' | 'email' | 'tel';
  defaultValue?: string;
  error?: string;
  optional?: boolean;
  help?: string;
  required?: boolean;
  id?: string;
}) {
  const generated = useId();
  const id = props.id ?? generated;
  const helpId = `${id}-help`;
  return (
    <div className="field">
      <label htmlFor={id}>
        {props.label}
        {props.optional ? <span className="optional"> {copy.optional}</span> : null}
      </label>
      {props.help && !props.error ? (
        <p id={helpId} className="help">
          {props.help}
        </p>
      ) : null}
      <input
        id={id}
        name={props.name}
        type={props.type ?? 'text'}
        autoComplete={props.autoComplete}
        defaultValue={props.defaultValue}
        required={props.required ?? !props.optional}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={props.error ? `${id}-error` : props.help ? helpId : undefined}
      />
      {props.error ? (
        <p id={`${id}-error`} className="field-error">
          {props.error}
        </p>
      ) : null}
    </div>
  );
}

export function PasswordField(props: {
  name: string;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  rule?: string;
  error?: string;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const ruleId = `${id}-rule`;
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      {props.rule ? (
        <p id={ruleId} className="help">
          {props.rule}
        </p>
      ) : null}
      <div className="password-row">
        <input
          id={id}
          name={props.name}
          type={shown ? 'text' : 'password'}
          autoComplete={props.autoComplete}
          required
          aria-invalid={props.error ? true : undefined}
          aria-describedby={
            [props.rule ? ruleId : null, props.error ? `${id}-error` : null].filter(Boolean).join(' ') || undefined
          }
        />
        <button type="button" className="button-secondary" onClick={() => setShown((value) => !value)}>
          {shown ? copy.hidePassword : copy.showPassword}
        </button>
      </div>
      {props.error ? (
        <p id={`${id}-error`} className="field-error">
          {props.error}
        </p>
      ) : null}
    </div>
  );
}

export function Submit({ pending, children, busy }: { pending: boolean; children: ReactNode; busy: string }) {
  // The button stays enabled during the request so a keyboard user is never trapped; the action ignores a repeated press by design.
  return (
    <button type="submit" className="button-primary" aria-disabled={pending || undefined}>
      {pending ? busy : children}
    </button>
  );
}
