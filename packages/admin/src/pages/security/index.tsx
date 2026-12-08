import { useEffect, useState } from 'react';
import { AlertDialog, Banner, Button, Field, Input, PageHeader, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';
import { IpAllowlistSection } from './ip-allowlist.tsx';
import { MfaEnroll } from './mfa-enroll.tsx';
import { SessionsSection } from './sessions.tsx';

type MfaStatus = {
  enrolled: boolean;
  pending: boolean;
  required: boolean;
  recovery_codes_left: number;
};

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; mfa: MfaStatus; account: string };

export default function SecurityPage({ signal, api, can, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [disableOpen, setDisableOpen] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void attempt;
    setState({ status: 'loading' });
    Promise.all([
      api.get<MfaStatus>('/api/mfa', { signal }),
      api.get<{ identity: { email: string } }>('/api/admin/session', { signal }),
    ])
      .then(([mfa, session]) => setState({ status: 'ready', mfa, account: session.identity.email }))
      .catch((error: unknown) => {
        if (signal.aborted) return;
        void error;
        setState({ status: 'error' });
      });
  }, [api, signal, attempt]);

  if (state.status === 'loading')
    return <Skeleton label={t('generic.loading', { thing: label('nav.account.security') })} />;
  if (state.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  async function runDisable() {
    if (busy || code.trim() === '') return;
    setBusy(true);
    try {
      await api.delete('/api/mfa/totp', { signal, body: { code: code.replace(/\s/g, '') } });
      announce(t('mfa.disabled'));
      setAttempt((n) => n + 1);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'precondition_failed') {
        announce(t('auth.your_role_requires_two_step_verification_so_you_'));
      } else {
        announce(t('mfa.error_bad_code'));
      }
    } finally {
      setCode('');
      setDisableOpen(false);
      setBusy(false);
    }
  }

  async function runRegen() {
    if (busy || code.trim() === '') return;
    setBusy(true);
    try {
      const body = await api.post<{ recovery_codes: string[] }>(
        '/api/mfa/recovery-codes/regenerate',
        { code: code.replace(/\s/g, '') },
        { signal },
      );
      announce(t('mfa.codes_replaced', { n: body.recovery_codes?.length ?? 0 }));
      setAttempt((n) => n + 1);
    } catch {
      announce(t('mfa.error_bad_code'));
    } finally {
      setCode('');
      setRegenOpen(false);
      setBusy(false);
    }
  }

  return (
    <Stack gap="6">
      <div data-page-heading tabIndex={-1}>
        <PageHeader title={label('nav.account.security')} description={t('security.page_body')} />
      </div>

      <SessionsSection api={api} signal={signal} announce={announce} />

      <Stack gap="3">
        <h2>{t('mfa.section_heading')}</h2>
        {state.mfa.enrolled ? (
          <Stack gap="2">
            <Banner tone="success" title={t('mfa.enabled')} />
            <p>{t('mfa.recovery_left', { n: state.mfa.recovery_codes_left })}</p>
            <Button variant="secondary" onClick={() => setRegenOpen(true)}>
              {t('auth.create_new_recovery_codes')}
            </Button>
            <Button variant="danger" onClick={() => setDisableOpen(true)}>
              {t('mfa.turn_off')}
            </Button>
          </Stack>
        ) : (
          <MfaEnroll
            account={state.account}
            api={api}
            signal={signal}
            onDone={() => {
              announce(t('mfa.enabled'));
              setAttempt((n) => n + 1);
            }}
          />
        )}
      </Stack>

      <IpAllowlistSection api={api} signal={signal} canWrite={can(PERMISSIONS.requireMfa)} announce={announce} />

      {(disableOpen || regenOpen) && (
        <Field name="code" label={t('auth.code_label')}>
          <Input name="code" value={code} onChange={setCode} autoComplete="one-time-code" />
        </Field>
      )}

      <AlertDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title={t('auth.mf_08_title')}
        description={t('mfa.turn_off_body')}
        confirmLabel={t('mfa.turn_off')}
        cancelLabel={t('generic.cancel')}
        tone="danger"
        level={2}
        onConfirm={() => void runDisable()}
      />
      <AlertDialog
        open={regenOpen}
        onOpenChange={setRegenOpen}
        title={t('auth.mf_07_title')}
        description={t('mfa.replace_body')}
        confirmLabel={t('auth.create_new_recovery_codes')}
        cancelLabel={t('generic.cancel')}
        tone="danger"
        level={2}
        onConfirm={() => void runRegen()}
      />
    </Stack>
  );
}
