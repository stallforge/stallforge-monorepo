import { useEffect, useState } from 'react';
import { applyLocale } from '../../i18n/direction.ts';
import { setLocale } from '../../i18n/index.ts';
import { Banner, Button, Field, PageHeader, Select, Skeleton, Stack, Switch } from '../../kit/index.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { applyAppearance } from '../../theme/apply.ts';
import { change, type Density, languageLabel, type Preferences, type Theme } from './model.ts';

type LocaleRow = { code: string; name?: string };

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; prefs: Preferences; locales: readonly LocaleRow[] };

export default function PreferencesPage({ signal, api, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    void attempt;
    setState({ status: 'loading' });
    Promise.all([
      api.get<{
        locale: string | null;
        theme: Theme;
        density: Density;
        shortcuts: boolean;
      }>('/api/admin/preferences', { signal }),
      api.get<{ locales: LocaleRow[] }>('/api/admin/locales', { signal }).catch(() => ({ locales: [{ code: 'en' }] })),
    ])
      .then(([prefs, locales]) =>
        setState({
          status: 'ready',
          prefs: {
            locale: prefs.locale,
            theme: prefs.theme ?? 'system',
            density: prefs.density ?? 'comfortable',
            shortcuts: prefs.shortcuts !== false,
          },
          locales: locales.locales?.length ? locales.locales : [{ code: 'en' }],
        }),
      )
      .catch((error: unknown) => {
        if (signal.aborted) return;
        void error;
        setState({ status: 'error' });
      });
  }, [api, signal, attempt]);

  useEffect(() => {
    if (state.status !== 'ready') return;
    applyAppearance(document.documentElement, { theme: state.prefs.theme, density: state.prefs.density });
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () =>
      applyAppearance(document.documentElement, { theme: state.prefs.theme, density: state.prefs.density });
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [state]);

  if (state.status === 'loading')
    return <Skeleton label={t('generic.loading', { thing: label('nav.account.preferences') })} />;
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

  async function save<K extends keyof Preferences>(key: K, value: Preferences[K]) {
    if (state.status !== 'ready') return;
    const ready: Extract<State, { status: 'ready' }> = state;
    const { next, revert } = change(ready.prefs, key, value);
    setState({ status: 'ready', prefs: next, locales: ready.locales });
    if (key === 'theme' || key === 'density') {
      applyAppearance(document.documentElement, { theme: next.theme, density: next.density });
    }
    if (key === 'locale') {
      const code = value === null ? 'en' : String(value);
      setLocale(code);
      applyLocale(document.documentElement, code);
    }
    try {
      await api.put('/api/admin/preferences', { [key]: value }, { signal, idempotencyKey: crypto.randomUUID() });
    } catch (error) {
      setState({ status: 'ready', prefs: revert, locales: ready.locales });
      if (key === 'theme' || key === 'density') {
        applyAppearance(document.documentElement, { theme: revert.theme, density: revert.density });
      }
      if (key === 'locale') {
        const code = revert.locale ?? 'en';
        setLocale(code);
        applyLocale(document.documentElement, code);
      }
      announce(t('preferences.save_failed'));
      void error;
    }
  }

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader title={label('nav.account.preferences')} description={t('preferences.page_body')} />
      </div>
      <Field name="locale" label={t('preferences.language')}>
        <Select
          name="locale"
          value={state.prefs.locale ?? 'en'}
          onChange={(value) => void save('locale', value === 'en' ? 'en' : value)}
          options={state.locales.map((row) => ({
            value: row.code,
            label: row.name ?? languageLabel(row.code),
          }))}
        />
      </Field>
      <Field name="theme" label={t('preferences.theme')}>
        <Select
          name="theme"
          value={state.prefs.theme}
          onChange={(value) => void save('theme', value as Theme)}
          options={[
            { value: 'system', label: t('preferences.theme_system') },
            { value: 'light', label: t('preferences.theme_light') },
            { value: 'dark', label: t('preferences.theme_dark') },
          ]}
        />
      </Field>
      <Field name="density" label={t('preferences.density')}>
        <Select
          name="density"
          value={state.prefs.density}
          onChange={(value) => void save('density', value as Density)}
          options={[
            { value: 'comfortable', label: t('preferences.density_comfortable') },
            { value: 'compact', label: t('preferences.density_compact') },
          ]}
        />
      </Field>
      <Switch
        name="shortcuts"
        checked={state.prefs.shortcuts}
        onChange={(checked) => void save('shortcuts', checked)}
        label={t('preferences.shortcuts')}
      />
    </Stack>
  );
}
