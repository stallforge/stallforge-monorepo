import { type FormEvent, useState } from 'react';
import { Banner, Button, Field, Form, Input, PasswordInput, Stack } from '../kit/index.ts';
import { useT } from '../shell/use-t.ts';
import type { SessionStore } from './session-store.ts';
import { INITIAL, next, type SignInState, tokenOf } from './sign-in-machine.ts';

export type SignInViewProps = {
  /** POST /api/auth/sign-in; returns the status, the parsed body and the parsed Retry-After. A network failure returns status 0. */
  send: (body: {
    email: string;
    password: string;
  }) => Promise<{ status: number; body: unknown; retryAfterSeconds?: number }>;
  store: SessionStore;
  /** Called once the machine reaches `done` or `enroll`; the app boots again to read the session from the server. */
  onSignedIn: () => void;
  onNeedsVerify: (challenge: string, methods: readonly ('totp' | 'recovery')[]) => void;
};

export function SignInView({ send, store, onSignedIn, onNeedsVerify }: SignInViewProps) {
  const t = useT();
  const [state, setState] = useState<SignInState>(INITIAL);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await send({ email, password }).catch(() => ({ status: 0, body: null }));
    const token = tokenOf(answer.status, answer.body);
    if (token !== null) store.set(token); // the machine never sees it; a limited enrollment session carries one too
    const after = next(state, { type: 'answer', ...answer });
    setState(after);
    setBusy(false);
    setPassword(''); // the password never stays in state after a round trip
    if (after.step === 'verify') onNeedsVerify(after.challenge, after.methods);
    else if (after.step === 'done' || after.step === 'enroll') onSignedIn();
  }

  // Wrong credentials and a paused account share one message, so the screen never says which one happened.
  const error =
    state.step !== 'credentials'
      ? undefined
      : state.error === 'bad_credentials' || state.error === 'locked'
        ? t('auth.wrong_credentials')
        : state.error === 'expired'
          ? t('auth.challenge_expired')
          : state.error === 'network'
            ? t('generic.region_failed_title')
            : undefined;

  return (
    <Stack gap="4">
      <h1 data-page-heading tabIndex={-1}>
        {t('auth.sign_in_title')}
      </h1>
      {state.step === 'credentials' && state.error === 'ip_denied' ? (
        <Banner tone="danger" title={t('auth.ip_denied_title')}>
          {t('auth.ip_denied_body', { address: state.address ?? '' })}
        </Banner>
      ) : null}
      <Form
        summaryTitle={t('generic.error_summary_title')}
        summary={error === undefined ? [] : [{ id: 'email', label: t('auth.email'), message: error }]}
        onSubmit={submit}
      >
        <Field name="email" label={t('auth.email')}>
          <Input name="email" type="email" autoComplete="username" value={email} onChange={setEmail} />
        </Field>
        <Field name="password" label={t('auth.password')}>
          <PasswordInput
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
            showLabel={t('auth.show_password')}
            hideLabel={t('auth.hide_password')}
          />
        </Field>
        <Button type="submit" variant="primary" busy={busy}>
          {busy ? t('auth.signing_in') : t('auth.sign_in_button')}
        </Button>
      </Form>
      <p>{t('auth.lost_access')}</p>
    </Stack>
  );
}
// VERIFY: `Banner`, `Input` and `PasswordInput` props (tone, title, visible, onVisibleChange, showLabel, hideLabel) follow the kit once those files exist; only Button, Field, Form, Stack and OtpInput are drafted so far.
