'use client';
import { useActionState, useEffect, useRef } from 'react';
import { type FormState, requestDeletionAction } from '../../app/actions/account.ts';
import { copy, message } from '../../copy/account.ts';
import { PasswordField, Submit } from './password-field.tsx';

const idle: FormState = { status: 'idle', key: null, email: '', fields: {} };

export function DeleteAccount() {
  const [state, action, pending] = useActionState(requestDeletionAction, idle);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (state.status === 'done') dialog.current?.close();
  }, [state.status]);
  if (state.status === 'done') {
    return (
      <>
        <p role="status">{copy.deletionReceived}</p>
        <button type="button" aria-disabled="true">
          {copy.deletionRequested}
        </button>
      </>
    );
  }
  return (
    <>
      <button ref={opener} type="button" className="button-danger" onClick={() => dialog.current?.showModal()}>
        {copy.deleteAccount}
      </button>
      <dialog ref={dialog} aria-labelledby="delete-dialog-title" onClose={() => opener.current?.focus()}>
        <form action={action}>
          <h2 id="delete-dialog-title">{copy.deleteDialogTitle}</h2>
          <p>{copy.deleteDialogBody}</p>
          {state.status === 'error' && state.key ? <p role="alert">{message(state.key)}</p> : null}
          <PasswordField name="password" label={copy.currentPassword} autoComplete="current-password" />
          <Submit pending={pending} busy={copy.deleteBusy}>
            {copy.deleteConfirm}
          </Submit>
          <button type="button" className="button-secondary" onClick={() => dialog.current?.close()}>
            {copy.cancel}
          </button>
        </form>
      </dialog>
    </>
  );
}
