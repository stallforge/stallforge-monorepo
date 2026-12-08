import { lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Banner, Button, Checkbox, Field, OtpInput, Skeleton, Stack } from '../../kit/index.ts';
import { type ApiClient, ApiError } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { downloadOnce, groupCode, initialEnroll, nextEnroll, recoveryText } from './model.ts';

const QrSvg = lazy(() => import('../../security/qr-svg.tsx'));

export type MfaEnrollProps = {
  account: string;
  api: ApiClient;
  signal?: AbortSignal;
  onDone: () => void;
};

function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

async function post(api: ApiClient, path: string, body: unknown, signal?: AbortSignal) {
  try {
    const answer = await api.post(path, body, signal === undefined ? undefined : { signal });
    return { status: 200, body: answer };
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, body: null };
    return { status: 0, body: null };
  }
}

export function MfaEnroll({ account, api, signal, onDone }: MfaEnrollProps) {
  const t = useT();
  const [state, dispatch] = useReducer(nextEnroll, initialEnroll);
  const [code, setCode] = useState('');
  const [qrUnavailable, setQrUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const focus = useRef<HTMLDivElement>(null);
  const onQrUnavailable = useCallback(() => setQrUnavailable(true), []);

  // Focus the first control when the enrollment step changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state.step` is the intentional trigger
  useEffect(() => {
    focus.current?.querySelector<HTMLElement>('button, input, [tabindex]')?.focus();
  }, [state.step]);

  async function begin() {
    if (busy) return;
    setBusy(true);
    dispatch({ type: 'start' });
    const res = await post(api, '/api/mfa/totp/begin', {}, signal);
    dispatch({ type: 'begun', status: res.status, body: res.body });
    setBusy(false);
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    const res = await post(api, '/api/mfa/totp/confirm', { code: code.replace(/\s/g, '') }, signal);
    setCode('');
    dispatch({ type: 'confirmed', status: res.status, body: res.body });
    setBusy(false);
  }

  function save() {
    const text = recoveryText(state.recovery ?? [], account, t('mfa.recovery_title'));
    downloadOnce(text, URL, (url) => {
      const a = document.createElement('a');
      a.href = url;
      a.download = 'recovery-codes.txt';
      a.click();
    });
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Clipboard may be refused; the text stays on screen for manual copy.
    }
  }

  if (state.step === 'done') return null;

  const errMessage =
    state.error === 'bad_code'
      ? t('mfa.error_bad_code')
      : state.error === 'expired'
        ? t('mfa.error_expired')
        : state.error === 'limited'
          ? t('mfa.error_limited')
          : state.error === 'network'
            ? t('mfa.error_network')
            : undefined;

  return (
    <Stack gap="4">
      <div ref={focus}>
        {state.step === 'intro' ? (
          <Stack gap="3">
            <h2>{t('auth.enroll_title')}</h2>
            <p>{t('auth.enroll_body')}</p>
            <Button variant="primary" busy={busy} onClick={() => void begin()}>
              {t('mfa.setup_start')}
            </Button>
          </Stack>
        ) : null}

        {state.step === 'key' && state.setup !== null ? (
          <Stack gap="3">
            <h2>{t('mfa.setup_key')}</h2>
            {errMessage !== undefined ? <Banner tone="danger" title={errMessage} /> : null}
            <div className="ds-row">
              {!qrUnavailable ? (
                <Suspense fallback={<Skeleton label={t('mfa.qr_title')} />}>
                  <QrSvg
                    text={state.setup.uri}
                    title={t('mfa.qr_title')}
                    description={t('mfa.qr_description')}
                    onUnavailable={onQrUnavailable}
                  />
                </Suspense>
              ) : (
                <Banner tone="info" title={t('mfa.qr_unavailable')} />
              )}
              <Stack gap="2">
                <p>
                  <strong>{t('mfa.setup_key')}</strong>
                </p>
                <code>{groupSecret(state.setup.secret)}</code>
                <Button variant="secondary" onClick={() => void copyText(state.setup?.secret ?? '')}>
                  {t('mfa.copy_key')}
                </Button>
              </Stack>
            </div>
            <Button variant="primary" onClick={() => dispatch({ type: 'show-confirm' })}>
              {t('mfa.next')}
            </Button>
          </Stack>
        ) : null}

        {state.step === 'confirm' ? (
          <Stack gap="3">
            <h2>{t('auth.verify_title')}</h2>
            {errMessage !== undefined ? <Banner tone="danger" title={errMessage} /> : null}
            <Field name="code" label={t('auth.code_label')}>
              <OtpInput
                name="code"
                value={code}
                onChange={setCode}
                label={t('auth.code_label')}
                cellLabel={(position, total) => t('auth.code_cell', { position, total })}
                disabled={busy}
              />
            </Field>
            <Button variant="primary" busy={busy} onClick={() => void confirm()}>
              {t('mfa.turn_on')}
            </Button>
          </Stack>
        ) : null}

        {state.step === 'recovery' && state.recovery !== null ? (
          <Stack gap="3">
            <h2>{t('auth.mf_03_heading')}</h2>
            <ul className="ds-code-list">
              {state.recovery.map((raw) => (
                <li key={raw}>
                  <code>{groupCode(raw)}</code>
                </li>
              ))}
            </ul>
            <Stack gap="2">
              <Button
                variant="secondary"
                onClick={() => void copyText(state.recovery?.map(groupCode).join('\n') ?? '')}
              >
                {t('mfa.copy_codes')}
              </Button>
              <Button variant="secondary" onClick={save}>
                {t('mfa.download_codes')}
              </Button>
              <Button variant="secondary" onClick={() => window.print()}>
                {t('mfa.print_codes')}
              </Button>
            </Stack>
            <Checkbox
              name="saved"
              checked={state.saved}
              onChange={(checked) => dispatch({ type: 'saved', value: checked })}
              label={t('mfa.saved_label')}
            />
            <Button
              variant="primary"
              aria-disabled={!state.saved || undefined}
              aria-describedby={!state.saved ? 'mfa-done-reason' : undefined}
              onClick={() => {
                if (!state.saved) return;
                dispatch({ type: 'finish' });
                onDone();
              }}
            >
              {t('mfa.done')}
            </Button>
            {!state.saved ? <p id="mfa-done-reason">{t('mfa.done_reason')}</p> : null}
          </Stack>
        ) : null}
      </div>
    </Stack>
  );
}
