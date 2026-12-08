import { Component, type ErrorInfo, type ReactNode, useEffect, useRef, useState } from 'react';
import { Badge, Banner, Button, Skeleton, Stack } from '../kit/index.ts';
import { useT } from '../shell/use-t.ts';
import { createHost, type HostOptions } from './host.ts';
import { type LoadError, loadModule, moduleUrl, startModule } from './loader.ts';

type Props = {
  plugin: string;
  hash: string;
  titleKey: string;
  hostOptions: Omit<HostOptions, 'plugin'>;
};

type BoundaryProps = { children: ReactNode; onError: () => void };
type BoundaryState = { failed: boolean };

class ModuleBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false };
  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }
  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    this.props.onError();
  }
  override render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

function failKey(error: LoadError | 'throw' | 'timeout' | 'shape' | null): string {
  if (error === 'timeout') return 'modules.failed_timeout';
  if (error === 'network') return 'modules.failed_network';
  if (error === 'shape') return 'modules.failed_shape';
  if (error === 'blocked') return 'modules.failed_blocked';
  return 'modules.failed';
}

export function ModuleMount({ plugin, hash, titleKey, hostOptions }: Props) {
  const t = useT();
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [fail, setFail] = useState<LoadError | 'throw' | 'timeout' | 'shape' | null>(null);
  const [_attempt, setAttempt] = useState(0);
  const apiBase = hostOptions.apiBase;
  const transport = hostOptions.transport;
  const token = hostOptions.token;
  const locale = hostOptions.locale;
  const identityId = hostOptions.identityId;
  const permissions = hostOptions.permissions;
  const theme = hostOptions.theme;
  const translate = hostOptions.t;
  const navigate = hostOptions.navigate;
  const announce = hostOptions.announce;
  const setDirty = hostOptions.setDirty;

  useEffect(() => {
    let leave: (() => void) | null = null;
    let cancelled = false;
    setState('loading');
    setFail(null);
    void (async () => {
      const url = moduleUrl(apiBase, plugin, hash);
      const loaded =
        url === null
          ? { ok: false as const, error: 'blocked' as const }
          : await loadModule({ apiBase, url, plugin, hash }, (u) => import(/* @vite-ignore */ u));
      if (cancelled) return;
      if (!loaded.ok) {
        setFail(loaded.error);
        setState('failed');
        return;
      }
      const running = await startModule(
        loaded.module,
        container.current,
        createHost({
          plugin,
          apiBase,
          transport,
          token,
          locale,
          identityId,
          permissions,
          theme,
          t: translate,
          navigate,
          announce,
          setDirty,
        }),
      );
      if (cancelled) {
        if (running.state === 'mounted') running.unmount();
        return;
      }
      if (running.state === 'failed') {
        setFail(running.reason);
        setState('failed');
        return;
      }
      leave = running.unmount;
      setState('ready');
    })();
    return () => {
      cancelled = true;
      leave?.();
    };
  }, [
    plugin,
    hash,
    apiBase,
    transport,
    token,
    locale,
    identityId,
    permissions,
    theme,
    translate,
    navigate,
    announce,
    setDirty,
  ]);

  return (
    <Stack gap="4">
      <div>
        <h1 data-page-heading tabIndex={-1}>
          {t(titleKey)}
        </h1>
        <Badge tone="warning">{t('modules.plugin_code')}</Badge>
        <p>{t('modules.plugin_code_help')}</p>
      </div>
      {state === 'loading' ? <Skeleton label={t('modules.loading')} /> : null}
      {state === 'failed' ? (
        <Banner title={t(failKey(fail))} tone="danger">
          <Button type="button" onClick={() => setAttempt((n) => n + 1)}>
            {t('modules.retry')}
          </Button>
        </Banner>
      ) : null}
      <ModuleBoundary onError={() => setState('failed')}>
        <section ref={container} aria-label={t(titleKey)} />
      </ModuleBoundary>
    </Stack>
  );
}
