'use client';
import Link from 'next/link';
import { useActionState } from 'react';
import {
  type FormState,
  forgotAction,
  lookupAction,
  registerAction,
  resetAction,
  signInAction,
  verifyAction,
} from '../../app/actions/account.ts';
import { copy, message } from '../../copy/account.ts';
import { formatMinor } from '../../lib/money.ts';
import { orderView, type PublicOrder } from '../../lib/order-view.ts'; // pure module, safe in a client component
import { ErrorSummary, Field, type Item, PasswordField, Submit } from './password-field.tsx';

const idle: FormState = { status: 'idle', key: null, email: '', fields: {} };
const summaryOf = (state: FormState, fieldIds: Record<string, string>): Item[] =>
  state.status !== 'error' || state.key === null ? [] : [{ id: fieldIds.first ?? 'form', text: message(state.key) }];

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signInAction, idle);
  return (
    <form action={action} noValidate={false}>
      <ErrorSummary items={summaryOf(state, { first: 'email' })} version={state} />
      <input type="hidden" name="next" value={next} />
      <Field name="email" label={copy.email} type="email" autoComplete="email" defaultValue={state.email} />
      <PasswordField name="password" label={copy.password} autoComplete="current-password" />
      <Submit pending={pending} busy={copy.signInBusy}>
        {copy.signInSubmit}
      </Submit>
      <p>
        <Link href="/account/forgot-password">{copy.forgotLink}</Link>{' '}
        <Link href="/account/register">{copy.createLink}</Link>
      </p>
    </form>
  );
}

export function RegisterForm({ rule }: { rule: string }) {
  const [state, action, pending] = useActionState(registerAction, idle);
  if (state.status === 'done') {
    // The same words for a new and an existing email. The address is shown from the form the visitor typed, never from the server.
    return (
      <section aria-labelledby="done-title">
        <h2 id="done-title">{copy.checkEmailTitle}</h2>
        <p>{copy.checkEmailBody}</p>
      </section>
    );
  }
  return (
    <form action={action}>
      <ErrorSummary items={summaryOf(state, { first: 'email' })} version={state} />
      <Field name="email" label={copy.email} type="email" autoComplete="email" defaultValue={state.email} />
      <PasswordField name="password" label={copy.password} autoComplete="new-password" rule={rule} />
      <Field name="first_name" label={copy.firstName} autoComplete="given-name" optional />
      <Field name="last_name" label={copy.lastName} autoComplete="family-name" optional />
      <label className="check">
        <input type="checkbox" name="marketing_opt_in" /> {copy.marketingOptIn}
      </label>
      <Submit pending={pending} busy={copy.registerBusy}>
        {copy.registerSubmit}
      </Submit>
    </form>
  );
}

export function ForgotForm() {
  const [state, action, pending] = useActionState(forgotAction, idle);
  if (state.status === 'done') return <p role="status">{copy.resetSent}</p>;
  return (
    <form action={action}>
      <ErrorSummary items={summaryOf(state, { first: 'email' })} version={state} />
      <Field name="email" label={copy.email} type="email" autoComplete="email" defaultValue={state.email} />
      <Submit pending={pending} busy={copy.forgotBusy}>
        {copy.forgotSubmit}
      </Submit>
    </form>
  );
}

/** Renders only a hidden token and one clear button. The token is spent only when the visitor presses it. */
export function ResetForm({ token, rule }: { token: string; rule: string }) {
  const [state, action, pending] = useActionState(resetAction, idle);
  return (
    <form action={action}>
      <ErrorSummary items={summaryOf(state, { first: 'password' })} version={state} />
      <input type="hidden" name="token" value={token} />
      <PasswordField name="password" label={copy.newPassword} autoComplete="new-password" rule={rule} />
      <Submit pending={pending} busy={copy.resetBusy}>
        {copy.resetSubmit}
      </Submit>
    </form>
  );
}

export function VerifyForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(verifyAction, idle);
  return (
    <form action={action}>
      <ErrorSummary items={summaryOf(state, {})} version={state} />
      <input type="hidden" name="token" value={token} />
      <Submit pending={pending} busy={copy.verifyBusy}>
        {copy.verifySubmit}
      </Submit>
    </form>
  );
}

export function LookupForm() {
  const [state, action, pending] = useActionState(lookupAction, idle);
  if (state.status === 'done' && state.order) {
    const view = orderView(state.order as PublicOrder); // VERIFY: the lookup answer is the generated PublicOrder
    return (
      <section aria-labelledby="order-title">
        <h2 id="order-title">{copy.orderTitle(view.number)}</h2>
        <p>
          {view.statusWords.order}. {view.statusWords.payment}.
        </p>
        <dl>
          {view.totals.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{formatMinor(row.amount, view.currency)}</dd>
            </div>
          ))}
        </dl>
      </section>
    );
  }
  return (
    <form action={action}>
      <ErrorSummary items={summaryOf(state, { first: 'number' })} version={state} />
      <Field name="number" label={copy.orderNumber} autoComplete="off" defaultValue="" />
      <Field name="email" label={copy.email} type="email" autoComplete="email" defaultValue={state.email} />
      <Submit pending={pending} busy={copy.lookupBusy}>
        {copy.lookupSubmit}
      </Submit>
    </form>
  );
}
