'use client';
import { type ReactNode, useRef } from 'react';

export function ConfirmDialog(props: {
  openLabel: string;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  dismissLabel: string;
  action: (form: FormData) => void | Promise<void>;
  hidden?: Record<string, string>;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const titleId = `${props.title.replace(/\W+/g, '-')}-title`;
  const close = () => {
    dialog.current?.close();
    opener.current?.focus(); // some engines do not restore focus for a dialog closed from a click handler
  };
  return (
    <>
      <button ref={opener} type="button" className="button-secondary" onClick={() => dialog.current?.showModal()}>
        {props.openLabel}
      </button>
      <dialog ref={dialog} aria-labelledby={titleId} onClose={() => opener.current?.focus()}>
        <form action={props.action}>
          <h2 id={titleId}>{props.title}</h2>
          <div>{props.body}</div>
          {Object.entries(props.hidden ?? {}).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {props.children}
          <button type="submit" className="button-danger">
            {props.confirmLabel}
          </button>
          <button type="button" className="button-secondary" onClick={close}>
            {props.dismissLabel}
          </button>
        </form>
      </dialog>
    </>
  );
}
