'use client';
import { useActionState } from 'react';
import { type FormState, saveAddressAction } from '../../app/actions/account.ts';
import { copy, message } from '../../copy/account.ts';
import { addressToForm } from '../../lib/address-form.ts';
import { ErrorSummary, Field, type Item, Submit } from './password-field.tsx';

const idle: FormState = { status: 'idle', key: null, email: '', fields: {} };
const FIELDS = [
  ['first_name', 'given-name', true],
  ['last_name', 'family-name', true],
  ['company', 'organization', false],
  ['line1', 'address-line1', true],
  ['line2', 'address-line2', false],
  ['city', 'address-level2', true],
  ['region', 'address-level1', false],
  ['postal_code', 'postal-code', true],
  ['country', 'country', true],
  ['phone', 'tel', false],
] as const;

export function AddressForm({ address }: { address?: Record<string, unknown> }) {
  const [state, action, pending] = useActionState(saveAddressAction, idle);
  const values = addressToForm(address ?? {});
  const errors: Item[] = Object.entries(state.fields).map(([name, kind]) => ({
    id: `address-${name}`,
    text: `${copy.addressFields[name] ?? name}: ${copy.fieldErrors[kind]}`,
  }));
  if (state.status === 'error' && errors.length === 0 && state.key)
    errors.push({ id: 'address-first_name', text: message(state.key) });
  return (
    <form action={action}>
      <ErrorSummary items={errors} version={state} />
      {typeof address?.id === 'string' ? <input type="hidden" name="id" value={address.id} /> : null}
      {FIELDS.map(([name, autoComplete, required]) => (
        <Field
          key={name}
          id={`address-${name}`}
          name={name}
          label={copy.addressFields[name]}
          autoComplete={autoComplete}
          optional={!required}
          defaultValue={values[name]}
          error={(() => {
            const fieldError = state.fields[name];
            return fieldError ? copy.fieldErrors[fieldError] : undefined;
          })()}
        />
      ))}
      <label className="check">
        <input type="checkbox" name="is_default" defaultChecked={values.is_default === 'on'} /> {copy.makeDefault}
      </label>
      <Submit pending={pending} busy={copy.saveBusy}>
        {copy.saveAddress}
      </Submit>
    </form>
  );
}
