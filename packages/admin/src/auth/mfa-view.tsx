import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Button, Field, Form, Input, OtpInput, Stack } from '../kit/index.ts';
import { useT } from '../shell/use-t.ts';
import type { SessionStore } from './session-store.ts';
import { type Method, next, type SignInState, tokenOf } from './sign-in-machine.ts';

export type MfaViewProps = {
  challenge: string;
  methods: readonly Method[];
  /** POST /api/auth/mfa/verify with { challenge, code } or { challenge, recovery_code }. */
  send: (body: {
    challenge: string;
    code?: string;
    recovery_code?: string;
  }) => Promise<{ status: number; body: unknown; retryAfterSeconds?: number }>;
  store: SessionStore;
  onSignedIn: () => void;
  onRestart: () => void;
};

export function MfaView({ challenge, methods, send, store, onSignedIn, onRestart }: MfaViewProps) {
  const t = useT();
  const [state, setState] = useState<SignInState>({ step: 'verify', challenge, methods, attempts: 0 });
  const [mode, setMode] = useState<Method>('totp');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLDivElement>(null);
  // Focus the code field when the view mounts and when the member switches method.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mode` is the intentional trigger
  useEffect(() => {
    first.current?.querySelector<HTMLElement>('input')?.focus();
  }, [mode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || state.step !== 'verify') return;
    setBusy(true);
    const answer = await send(
      mode === 'totp' ? { challenge: state.challenge, code } : { challenge: state.challenge, recovery_code: code },
    ).catch(() => ({ status: 0, body: null }));
    const token = tokenOf(answer.status, answer.body);
    if (token !== null) store.set(token);
    const after = next(state, { type: 'code-answer', ...answer });
    setState(after);
    setBusy(false);
    setCode('');
    if (after.step === 'done') onSignedIn();
    else if (after.step === 'credentials') onRestart(); // five wrong codes end the challenge: back to the first step with the expired text
  }

  const locked = state.step === 'verify' && state.error === 'locked';
  const message =
    state.step !== 'verify'
      ? undefined
      : state.error === 'bad_code'
        ? t('auth.code_wrong')
        : locked
          ? t('generic.rate_limited', { seconds: state.retryAfterSeconds ?? 60 })
          : state.error === 'network'
            ? t('generic.region_failed_title')
            : undefined;

  return (
    <Stack gap="4">
      <h1 data-page-heading tabIndex={-1}>
        {t('auth.verify_title')}
      </h1>
      <p>{t('auth.verify_body')}</p>
      <Form
        summaryTitle={t('generic.error_summary_title')}
        summary={message === undefined ? [] : [{ id: 'code', label: t('auth.code_label'), message }]}
        onSubmit={submit}
      >
        <div ref={first}>
          {mode === 'totp' ? (
            <Field name="code" label={t('auth.code_label')}>
              {/* No auto-submit: onComplete is left out on purpose, so a mistyped paste can be fixed before it counts as an attempt. */}
              <OtpInput
                name="code"
                value={code}
                onChange={setCode}
                label={t('auth.code_label')}
                cellLabel={(position, total) => t('auth.code_cell', { position, total })}
                disabled={busy}
              />
            </Field>
          ) : (
            <Field name="code" label={t('auth.recovery_label')} description={t('auth.recovery_help')}>
              <Input name="code" autoComplete="off" value={code} onChange={setCode} />
            </Field>
          )}
        </div>
        {/* aria-disabled, not disabled: the button keeps focus and the wait text stays reachable. */}
        <Button type="submit" variant="primary" busy={busy} aria-disabled={locked || undefined}>
          {t('auth.verify_button')}
        </Button>
      </Form>
      {methods.includes('recovery') ? (
        <Button
          variant="ghost"
          onClick={() => {
            setMode(mode === 'totp' ? 'recovery' : 'totp');
            setCode('');
          }}
        >
          {mode === 'totp' ? t('auth.use_recovery') : t('auth.use_authenticator')}
        </Button>
      ) : null}
      <Button variant="ghost" onClick={onRestart}>
        {t('auth.back_to_sign_in')}
      </Button>
    </Stack>
  );
}
// VERIFY: the recovery-code field name in the verify body (`recovery_code`) is the server's; confirm against the MFA routes before wiring. The copy key `auth.back_to_sign_in` is new and needs a deck row.
