import { type ReactNode, useEffect, useState } from 'react';
import { Banner, Button, EmptyState, Skeleton, Stack } from '../../kit/index.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useT } from '../../shell/use-t.ts';
import { PluginsFrame } from '../plugins/tabs-frame.tsx';
import { type DirectoryRegistry, loadDirectory, refreshRegistry } from './api.ts';
import { DirectoryDetailPanel } from './detail-panel.tsx';
import { DirectoryTable } from './directory-table.tsx';
import { DirectoryFiltersBar } from './filters.tsx';
import {
  clearedFilters,
  type DirectoryEntry,
  type DirectoryFilters,
  type DirectoryRow,
  filterEntries,
  isPartial,
  noticeOf,
  rowsFrom,
  typesIn,
} from './model.ts';
import { RegistryNotices } from './registry-notices.tsx';

const INSTALL_PERM = 'plugin:install';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ready';
      entries: DirectoryEntry[];
      registries: DirectoryRegistry[];
      registryNames: Record<string, string>;
    };

export default function DirectoryPage({ signal, api, can, href, go, announce }: PageProps) {
  const t = useT();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [filters, setFilters] = useState<DirectoryFilters>(clearedFilters());
  const [panel, setPanel] = useState<DirectoryRow | null>(null);
  const [refreshing, setRefreshing] = useState<ReadonlySet<string>>(new Set());

  async function load() {
    setState({ status: 'loading' });
    try {
      const answer = await loadDirectory(api, signal);
      const names: Record<string, string> = {};
      for (const registry of answer.registries) {
        names[registry.id] = registry.name ?? registry.id;
      }
      // Names may be missing on the directory answer; fill from the registries list when available.
      try {
        const listed = await api.get<{ registries: { id: string; name: string }[] }>('/api/registries', { signal });
        for (const registry of listed.registries ?? []) {
          names[registry.id] = registry.name;
        }
      } catch {
        /* browse still works with ids */
      }
      setState({
        status: 'ready',
        entries: answer.entries,
        registries: answer.registries,
        registryNames: names,
      });
      const neverIds = answer.registries
        .filter((registry) => noticeOf(registry.state).kind === 'checking')
        .map((registry) => registry.id);
      if (neverIds.length > 0) {
        void refreshMany(neverIds, names);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : t('ui.pluginsDirectory.load_error');
      setState({ status: 'error', message });
      announce(message);
    }
  }

  async function refreshMany(ids: string[], names: Record<string, string>) {
    setRefreshing(new Set(ids));
    try {
      await Promise.all(ids.map((id) => refreshRegistry(api, id, signal).catch(() => null)));
      const answer = await loadDirectory(api, signal);
      const nextNames = { ...names };
      for (const registry of answer.registries) {
        nextNames[registry.id] = nextNames[registry.id] ?? registry.name ?? registry.id;
      }
      setState({
        status: 'ready',
        entries: answer.entries,
        registries: answer.registries,
        registryNames: nextNames,
      });
    } finally {
      setRefreshing(new Set());
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per mount; api/signal stay for the page lifetime
  useEffect(() => {
    void load();
  }, []);

  const canInstall = can(INSTALL_PERM);

  let body: ReactNode;
  if (state.status === 'loading') {
    body = <Skeleton label={t('ui.pluginsDirectory.notice.checking')} />;
  } else if (state.status === 'error') {
    body = (
      <Banner title={t('ui.pluginsDirectory.load_error')} tone="danger">
        <p>{state.message}</p>
        <Button variant="secondary" onClick={() => void load()}>
          {t('ui.pluginsDirectory.retry')}
        </Button>
      </Banner>
    );
  } else {
    const filtered = filterEntries(state.entries, filters);
    const rows = rowsFrom(filtered, {
      registryCount: state.registries.length,
      registryNames: state.registryNames,
    });
    const partial = isPartial(state.registries);
    const hasAnyVerified = state.entries.length > 0 || state.registries.some((r) => noticeOf(r.state).kind === 'ok');
    const emptyAll = state.entries.length === 0 && !state.registries.some((r) => noticeOf(r.state).kind === 'checking');
    const emptyFiltered = state.entries.length > 0 && filtered.length === 0;

    body = (
      <Stack gap="4">
        {partial.partial ? (
          <Banner title={t('generic.gn_09_title')} tone="warning">
            <p>{t('generic.gn_09_body', { n: partial.failed, m: partial.ok + partial.failed })}</p>
            <Button
              variant="secondary"
              onClick={() =>
                void refreshMany(
                  state.registries
                    .filter((registry) => {
                      const kind = noticeOf(registry.state).kind;
                      return kind !== 'ok' && kind !== 'checking';
                    })
                    .map((registry) => registry.id),
                  state.registryNames,
                )
              }
            >
              {t('generic.gn_09_button')}
            </Button>
          </Banner>
        ) : null}

        <RegistryNotices
          registries={state.registries}
          names={state.registryNames}
          refreshing={refreshing}
          href={href}
          onRetry={(id) => void refreshMany([id], state.registryNames)}
        />

        {emptyAll && !state.registries.some((r) => noticeOf(r.state).kind === 'checking') ? (
          <EmptyState title={t('plugins.pl_14_heading')} description={t('plugins.pl_14_body')} />
        ) : (
          <>
            {hasAnyVerified || state.entries.length > 0 ? (
              <DirectoryFiltersBar
                filters={filters}
                types={typesIn(state.entries)}
                registries={state.registries.map((registry) => ({
                  id: registry.id,
                  name: state.registryNames[registry.id] ?? registry.id,
                }))}
                onChange={setFilters}
                onClear={() => setFilters(clearedFilters())}
              />
            ) : null}

            {emptyFiltered ? (
              <EmptyState
                title={t('generic.gn_11_heading', { things: t('ui.pluginsDirectory.results', { count: 0 }) })}
                description={t('generic.gn_11_body')}
                action={
                  <Button variant="secondary" onClick={() => setFilters(clearedFilters())}>
                    {t('generic.gn_11_button')}
                  </Button>
                }
              />
            ) : rows.length > 0 ? (
              <DirectoryTable
                rows={rows}
                canInstall={canInstall}
                showRegistry={state.registries.length > 1}
                go={go}
                onOpen={setPanel}
              />
            ) : null}
          </>
        )}
      </Stack>
    );
  }

  return (
    <>
      <PluginsFrame active="directory" href={href} go={go} api={api} signal={signal} restart={null} can={can}>
        {body}
      </PluginsFrame>
      <DirectoryDetailPanel
        row={panel}
        open={panel !== null}
        onOpenChange={(open) => {
          if (!open) {
            const key = panel?.key;
            setPanel(null);
            if (key) {
              const host = document.querySelector(`[data-directory-row="${CSS.escape(key)}"]`);
              if (host instanceof HTMLElement) host.focus();
            }
          }
        }}
        api={api}
        signal={signal}
        go={go}
        canInstall={canInstall}
      />
    </>
  );
}
