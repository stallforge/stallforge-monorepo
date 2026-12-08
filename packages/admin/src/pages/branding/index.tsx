import { useEffect, useMemo, useState } from 'react';
import { Banner, Button, Field, Input, PageHeader, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { applyBranding, logoAlt } from '../../theme/apply.ts';
import { type BrandingForm, type Check, canSave, failingRows, isHex, localChecks } from './model.ts';

type Stored = BrandingForm & { version: string };

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | {
      status: 'ready';
      stored: Stored;
      form: BrandingForm;
      serverOk: { accent: string; ok: boolean; checks: Check[] } | null;
    };

export default function BrandingPage({ signal, api, can, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!can('setting:write') && !can('setting:read')) {
      setState({ status: 'forbidden' });
      return;
    }
    void attempt;
    setState({ status: 'loading' });
    api
      .get<Stored>('/api/admin/branding', { signal })
      .then((body) => {
        const form: BrandingForm = {
          product_name: body.product_name,
          accent: body.accent,
          logo_url: body.logo_url ?? '',
        };
        setState({ status: 'ready', stored: body, form, serverOk: null });
        applyBranding(document.documentElement, {
          product_name: form.product_name,
          accent: form.accent,
          logo_url: form.logo_url || null,
        });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
      });
  }, [api, signal, attempt, can]);

  const local = useMemo(() => (state.status === 'ready' ? localChecks(state.form.accent) : null), [state]);

  const accentForCheck = state.status === 'ready' ? state.form.accent : '';
  useEffect(() => {
    if (state.status !== 'ready' || !isHex(accentForCheck) || !can('setting:read')) return;
    const accent = accentForCheck;
    let cancelled = false;
    void api
      .post<{ ok: boolean; checks: Check[]; nearest_passing: string | null }>(
        '/api/admin/branding/check',
        { accent },
        { signal },
      )
      .then((body) => {
        if (cancelled) return;
        setState((prev) =>
          prev.status === 'ready' ? { ...prev, serverOk: { accent, ok: body.ok, checks: body.checks ?? [] } } : prev,
        );
      })
      .catch(() => {
        if (cancelled) return;
        setState((prev) => (prev.status === 'ready' ? { ...prev, serverOk: null } : prev));
      });
    return () => {
      cancelled = true;
    };
  }, [api, signal, can, state.status, accentForCheck]);

  if (state.status === 'loading')
    return <Skeleton label={t('generic.loading', { thing: label('nav.platform.branding') })} />;
  if (state.status === 'forbidden') {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: 'setting:write' })}
      </Banner>
    );
  }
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

  const checks = state.serverOk?.checks ?? local?.checks ?? [];
  const failing = failingRows(checks);
  const writable = can('setting:write');
  const saveOk = writable && canSave(state.form, state.stored, state.serverOk);

  function patch(partial: Partial<BrandingForm>) {
    if (state.status !== 'ready') return;
    const form = { ...state.form, ...partial };
    setState({ ...state, form });
    if (partial.accent !== undefined && isHex(partial.accent)) {
      applyBranding(document.documentElement, {
        product_name: form.product_name,
        accent: partial.accent,
        logo_url: form.logo_url || null,
      });
    }
  }

  async function save() {
    if (state.status !== 'ready' || !saveOk || busy) return;
    setBusy(true);
    try {
      const body = await api.put<Stored>(
        '/api/admin/branding',
        {
          version: state.stored.version,
          product_name: state.form.product_name.trim(),
          accent: state.form.accent,
          logo_url: state.form.logo_url.trim() === '' ? null : state.form.logo_url.trim(),
        },
        { signal, idempotencyKey: crypto.randomUUID() },
      );
      announce(t('branding.saved'));
      setState({
        status: 'ready',
        stored: body,
        form: {
          product_name: body.product_name,
          accent: body.accent,
          logo_url: body.logo_url ?? '',
        },
        serverOk: { accent: body.accent, ok: true, checks: [] },
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'version_conflict') {
        announce(t('branding.version_conflict'));
        setAttempt((n) => n + 1);
      } else if (error instanceof ApiError) {
        announce(error.message);
      }
    } finally {
      setBusy(false);
    }
  }

  function applyNearest() {
    const nearest = local?.nearest;
    if (nearest === null || nearest === undefined) return;
    patch({ accent: nearest });
  }

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader title={label('nav.platform.branding')} description={t('branding.page_body')} />
      </div>
      <div className="ds-preview">
        {state.form.logo_url !== '' ? (
          <img src={state.form.logo_url} alt={logoAlt(true, state.form.product_name)} />
        ) : null}
        <strong>{state.form.product_name}</strong>
        <Button variant="primary">{t('branding.preview_button')}</Button>
      </div>
      <Field name="product_name" label={t('branding.name_label')}>
        <Input
          name="product_name"
          value={state.form.product_name}
          onChange={(value) => patch({ product_name: value })}
          disabled={!writable}
        />
      </Field>
      <Field name="accent" label={t('branding.accent_label')} description={t('branding.br_01_help')}>
        <Input
          name="accent"
          value={state.form.accent}
          onChange={(value) => patch({ accent: value })}
          disabled={!writable}
        />
      </Field>
      <Field name="logo_url" label={t('branding.logo_label')} description={t('branding.logo_help')}>
        <Input
          name="logo_url"
          value={state.form.logo_url}
          onChange={(value) => patch({ logo_url: value })}
          disabled={!writable}
        />
      </Field>
      {failing.length > 0 ? (
        <Stack gap="2">
          <Banner tone="warning" title={t('branding.contrast_fail')} />
          <table className="ds-table">
            <thead>
              <tr>
                <th>{t('branding.col_pair')}</th>
                <th>{t('branding.col_mode')}</th>
                <th>{t('branding.col_ratio')}</th>
                <th>{t('branding.col_min')}</th>
                <th>{t('branding.col_result')}</th>
              </tr>
            </thead>
            <tbody>
              {checks.map((row) => (
                <tr key={`${row.theme}-${row.pair}`}>
                  <td>{row.pair}</td>
                  <td>{row.theme}</td>
                  <td>{row.ratio.toFixed(2)}</td>
                  <td>{row.min}</td>
                  <td>{row.ok ? t('branding.pass') : t('branding.fail')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {local?.nearest !== null && local?.nearest !== undefined ? (
            <Button variant="secondary" onClick={applyNearest}>
              {t('branding.use_nearest')}
            </Button>
          ) : null}
        </Stack>
      ) : null}
      {writable ? (
        <Button variant="primary" busy={busy} aria-disabled={!saveOk || undefined} onClick={() => void save()}>
          {t('branding.save')}
        </Button>
      ) : null}
    </Stack>
  );
}
