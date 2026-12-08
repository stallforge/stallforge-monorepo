import { useEffect, useState } from 'react';
import { formatDate, formatRelative } from '../../i18n/format.ts';
import { AlertDialog, Badge, Banner, Button, EmptyState, Skeleton, Stack } from '../../kit/index.ts';
import { type ApiClient, ApiError } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { deviceLabel, orderSessions, othersCount, type SessionRow } from './model.ts';

type Props = {
  api: ApiClient;
  signal: AbortSignal;
  announce: (text: string) => void;
};

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; sessions: readonly SessionRow[] };

export function SessionsSection({ api, signal, announce }: Props) {
  const t = useT();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void attempt;
    setState({ status: 'loading' });
    api
      .get<{ sessions: SessionRow[] }>('/api/auth/sessions', { signal })
      .then((body) => setState({ status: 'ready', sessions: orderSessions(body.sessions ?? []) }))
      .catch((error: unknown) => {
        if (signal.aborted) return;
        void error;
        setState({ status: 'error' });
      });
  }, [api, signal, attempt]);

  if (state.status === 'loading') return <Skeleton label={t('sessions.heading')} />;
  if (state.status === 'error') {
    return (
      <Stack gap="3">
        <Banner tone="danger" title={t('generic.region_failed_title')}>
          {t('generic.region_failed_body')}
        </Banner>
        <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  const others = othersCount(state.sessions);

  async function revoke(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      await api.delete(`/api/auth/sessions/${encodeURIComponent(id)}`, {
        signal,
        idempotencyKey: crypto.randomUUID(),
      });
      announce(t('security.session_revoked'));
      setAttempt((n) => n + 1);
    } catch (error) {
      if (!(error instanceof ApiError && signal.aborted)) setAttempt((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  async function revokeOthers() {
    if (busy) return;
    setBusy(true);
    try {
      await api.post('/api/auth/sessions/revoke-others', {}, { signal, idempotencyKey: crypto.randomUUID() });
      announce(t('security.se_03_toast'));
      setAttempt((n) => n + 1);
    } catch {
      setAttempt((n) => n + 1);
    } finally {
      setBusy(false);
      setConfirmOthers(false);
    }
  }

  return (
    <Stack gap="3">
      <div>
        <h2>{t('sessions.heading')}</h2>
        <p>{t('sessions.help')}</p>
      </div>
      {state.sessions.length === 0 ? (
        <EmptyState title={t('sessions.empty_title')} description={t('sessions.empty_body')} />
      ) : (
        <ul className="ds-list">
          {state.sessions.map((row) => (
            <li key={row.id} className="ds-list-row">
              <div>
                <strong>{deviceLabel(row.device, t('sessions.unknown_device'))}</strong>
                {row.current ? <Badge>{t('sessions.this_session')}</Badge> : null}
                <p>
                  {row.address ?? t('sessions.unknown_device')} ·{' '}
                  <span title={formatDate(row.last_seen_at, 'datetime')}>{formatRelative(row.last_seen_at)}</span>
                </p>
              </div>
              {row.current ? null : (
                <Button variant="danger" busy={busy} onClick={() => void revoke(row.id)}>
                  {t('sessions.revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {others > 0 ? (
        <Button variant="secondary" onClick={() => setConfirmOthers(true)}>
          {t('security.se_03_confirm')}
        </Button>
      ) : null}
      <AlertDialog
        open={confirmOthers}
        onOpenChange={setConfirmOthers}
        title={t('security.se_03_title')}
        description={t('security.se_03_body', { n: others })}
        confirmLabel={t('security.se_03_confirm')}
        cancelLabel={t('generic.cancel')}
        tone="danger"
        level={1}
        onConfirm={() => void revokeOthers()}
      />
    </Stack>
  );
}
