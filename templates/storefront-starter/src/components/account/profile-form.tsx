'use client';
import { useActionState } from 'react';
import { type FormState, updateProfileAction } from '../../app/actions/account.ts';
import { copy, message } from '../../copy/account.ts';
import { ErrorSummary, Field, Submit } from './password-field.tsx';

const idle: FormState = { status: 'idle', key: null, email: '', fields: {} };

export function ProfileForm({
  customer,
}: {
  customer: { first_name: string | null; last_name: string | null; phone: string | null; marketing_opt_in: boolean };
}) {
  const [state, action, pending] = useActionState(updateProfileAction, idle);
  const items = state.status === 'error' && state.key ? [{ id: 'first_name', text: message(state.key) }] : [];
  return (
    <form action={action}>
      <ErrorSummary items={items} version={state} />
      {state.status === 'done' ? <p role="status">{copy.profileSaved}</p> : null}
      <Field
        name="first_name"
        label={copy.firstName}
        autoComplete="given-name"
        optional
        defaultValue={customer.first_name ?? ''}
      />
      <Field
        name="last_name"
        label={copy.lastName}
        autoComplete="family-name"
        optional
        defaultValue={customer.last_name ?? ''}
      />
      <Field
        name="phone"
        label={copy.phone}
        type="tel"
        autoComplete="tel"
        optional
        defaultValue={customer.phone ?? ''}
      />
      <label className="check">
        <input type="checkbox" name="marketing_opt_in" defaultChecked={customer.marketing_opt_in} />{' '}
        {copy.marketingOptIn}
      </label>
      <Submit pending={pending} busy={copy.saveBusy}>
        {copy.saveProfile}
      </Submit>
    </form>
  );
}
