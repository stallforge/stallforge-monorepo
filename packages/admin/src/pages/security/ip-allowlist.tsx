import { useEffect, useMemo, useState } from 'react';
import { Banner, Button, Field, Skeleton, Stack, Textarea } from '../../kit/index.ts';
import { type ApiClient, ApiError } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { excludesAddress, parseList } from './ip-model.ts';

type Props = {
  api: ApiClient;
  signal: AbortSignal;
  canWrite: boolean;
  announce: (text: string) => void;
};

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; text: string; yourAddress: string | null };

export function IpAllowlistSection({ api, signal, canWrite, announce }: Props) {
  const t = useT();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canWrite) {
      setState({ status: 'forbidden' });
      return;
    }
    void attempt;
    setState({ status: 'loading' });
    api
      .get<{ entries: string[]; your_address: string | null }>('/api/security/ip-allowlist', { signal })
      .then((body) =>
        setState({
          status: 'ready',
          text: (body.entries ?? []).join('\n'),
          yourAddress: body.your_address ?? null,
        }),
      )
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
      });
  }, [api, signal, attempt, canWrite]);

  const parsed = useMemo(() => (state.status === 'ready' ? parseList(state.text) : null), [state]);
  const lockout =
    state.status === 'ready' && parsed !== null ? excludesAddress(parsed.entries, state.yourAddress) : false;

  if (!canWrite || state.status === 'forbidden') return null;
  if (state.status === 'loading') return <Skeleton label={t('allowlist.label')} />;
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

  async function save() {
    if (state.status !== 'ready' || busy || parsed === null || parsed.errors.length > 0 || lockout) return;
    setBusy(true);
    try {
      const body = await api.put<{ entries: string[]; your_address: string | null }>(
        '/api/security/ip-allowlist',
        { entries: parsed.entries },
        { signal, idempotencyKey: crypto.randomUUID() },
      );
      setState({
        status: 'ready',
        text: (body.entries ?? []).join('\n'),
        yourAddress: body.your_address ?? state.yourAddress,
      });
      announce(t('allowlist.saved'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        announce(t('allowlist.excludes_you', { address: state.yourAddress ?? '' }));
      }
    } finally {
      setBusy(false);
    }
  }

  function addMine() {
    if (state.status !== 'ready' || state.yourAddress === null) return;
    const mine = state.yourAddress;
    const lines = state.text.trim() === '' ? [] : state.text.split(/\r?\n/);
    if (lines.some((line: string) => line.trim() === mine)) return;
    setState({ status: 'ready', text: [...lines, mine].join('\n'), yourAddress: mine });
  }

  return (
    <Stack gap="3">
      <div>
        <h2>{t('allowlist.label')}</h2>
        <p>{t('security.se_05_help')}</p>
      </div>
      <Field name="allowlist" label={t('allowlist.label')}>
        <Textarea
          name="allowlist"
          value={state.text}
          onChange={(value) => setState({ ...state, text: value })}
          rows={8}
        />
      </Field>
      {parsed?.errors.map((err) => (
        <Banner
          key={`${err.line}-${err.value}`}
          tone="danger"
          title={
            err.value === 'too_many'
              ? t('allowlist.too_many')
              : t('allowlist.line_error', { n: err.line, value: err.value })
          }
        />
      ))}
      {lockout && state.yourAddress !== null ? (
        <Banner tone="warning" title={t('allowlist.excludes_you', { address: state.yourAddress })} />
      ) : null}
      <Stack gap="2">
        {state.yourAddress !== null ? (
          <Button variant="secondary" onClick={addMine}>
            {t('allowlist.add_mine')}
          </Button>
        ) : null}
        <Button
          variant="primary"
          busy={busy}
          aria-disabled={(parsed !== null && parsed.errors.length > 0) || lockout || undefined}
          onClick={() => void save()}
        >
          {t('allowlist.save')}
        </Button>
      </Stack>
    </Stack>
  );
}
