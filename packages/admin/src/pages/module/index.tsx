import { useEffect, useMemo, useState } from 'react';
import { TOKEN_KEY } from '../../auth/session-store.ts';
import { Button, EmptyState, Stack } from '../../kit/index.ts';
import { ModuleMount } from '../../modules/mount.tsx';
import type { PageProps } from '../../shell/routes.ts';
import { useT } from '../../shell/use-t.ts';

type ModuleContribution = {
  id: string;
  plugin: string;
  kind: string;
  title_key: string;
  module?: { sha256: string; size: number };
};

type NavAnswer = {
  contributions?: { 'plugin.pages'?: ModuleContribution[] };
};

type SessionAnswer = {
  identity: { id: string };
  permissions: string[];
};

type LoadState =
  | { status: 'loading' }
  | { status: 'not_found' }
  | { status: 'error' }
  | {
      status: 'ready';
      titleKey: string;
      hash: string;
      identityId: string;
      permissions: string[];
    };

export default function ModulePage({ signal, params, api, go, announce, setDirty }: PageProps) {
  const t = useT();
  const plugin = params.plugin ?? '';
  const id = params.id ?? '';
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    void (async () => {
      try {
        const [nav, session] = await Promise.all([
          api.get<NavAnswer>('/api/admin/navigation', { signal }),
          api.get<SessionAnswer>('/api/admin/session', { signal }),
        ]);
        if (cancelled) return;
        const item = (nav.contributions?.['plugin.pages'] ?? []).find(
          (entry) => entry.id === `${plugin}/${id}` && entry.kind === 'module',
        );
        if (item?.module?.sha256 == null) {
          setState({ status: 'not_found' });
          return;
        }
        setState({
          status: 'ready',
          titleKey: item.title_key,
          hash: item.module.sha256,
          identityId: session.identity.id,
          permissions: session.permissions ?? [],
        });
      } catch {
        if (!cancelled && !signal.aborted) setState({ status: 'error' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, plugin, id, signal]);

  const hostOptions = useMemo(() => {
    if (state.status !== 'ready') return null;
    const token = sessionStorage.getItem(TOKEN_KEY) ?? '';
    return {
      locale: 'en',
      identityId: state.identityId,
      permissions: state.permissions,
      theme: 'light' as const,
      token,
      apiBase: '',
      transport: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) =>
        fetch(url, init),
      t: (key: string) => t(key),
      navigate: (path: string) => go(path),
      announce,
      setDirty: (flag: boolean) => setDirty(flag ? () => true : null),
    };
  }, [state, t, go, announce, setDirty]);

  if (state.status === 'loading') {
    return <p role="status">{t('modules.loading')}</p>;
  }
  if (state.status === 'not_found' || state.status === 'error' || hostOptions === null) {
    return (
      <Stack gap="4">
        <EmptyState
          title={t('modules.failed')}
          description={t('modules.plugin_code_help')}
          action={
            <Button type="button" onClick={() => go('/')}>
              {t('screens.back_home')}
            </Button>
          }
        />
      </Stack>
    );
  }

  return <ModuleMount plugin={plugin} hash={state.hash} titleKey={state.titleKey} hostOptions={hostOptions} />;
}
