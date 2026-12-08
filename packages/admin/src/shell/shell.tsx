import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Guard } from '../auth/guard.tsx';
import { Button, Stack } from '../kit/index.ts';
import type { ApiClient } from '../lib/api.ts';
import type { PageEntry } from '../pages/build-registry.ts';
import type { ConnState } from './connection.ts';
import { ConnectionBanner } from './connection-view.tsx';
import { HelpView } from './help-view.tsx';
import { createKeymap, isTypingTarget, type KeyContext } from './keymap.ts';
import { firstAllowed, type NavGroup } from './nav-model.ts';
import type { Candidate } from './palette.ts';
import { createRecents, pageCandidates } from './palette.ts';
import { PaletteView } from './palette-view.tsx';
import type { createRouter, Resolved } from './router.ts';
import type { PageComponent, PageProps } from './routes.ts';
import { Sidebar } from './sidebar.tsx';
import { Topbar, type TopbarProps } from './topbar.tsx';
import { useNavLabel, useT } from './use-t.ts';

type Router = ReturnType<typeof createRouter>;

/** Loads the page of the current route with its own abort signal; a failed import shows the error state with a retry, never a blank region. */
function PageHost({
  entry,
  route,
  router,
  context,
}: {
  entry: PageEntry<PageComponent> | undefined;
  route: Extract<Resolved, { kind: 'page' }>;
  router: Router;
  context: Pick<PageProps, 'api' | 'can' | 'announce' | 'href' | 'go'>;
}) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; Page: PageComponent }
  >({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const control = useRef<AbortController | null>(null);
  // Reload when the route, the registry entry or a manual retry changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: route id and attempt are intentional reload triggers
  useEffect(() => {
    if (entry === undefined) return; // no page registered for this route yet: the loading state stays
    setState({ status: 'loading' });
    const abort = new AbortController();
    control.current = abort;
    entry
      .load()
      .then((mod) => {
        if (!abort.signal.aborted) setState({ status: 'ready', Page: mod.default });
      })
      .catch(() => {
        if (!abort.signal.aborted) setState({ status: 'error' });
      });
    return () => {
      abort.abort();
      router.setDirty(null);
    }; // leaving the page cancels its fetches and clears its unsaved-changes check
  }, [entry, route.route.id, attempt, router]);
  if (state.status === 'error') {
    return (
      <Stack gap="4">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <p>{t('generic.region_failed_body')}</p>
        <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }
  if (state.status === 'loading')
    return <p role="status">{t('generic.loading', { thing: label(route.route.titleKey) })}</p>;
  const signal = control.current?.signal ?? new AbortController().signal;
  return (
    <state.Page
      {...context}
      signal={signal}
      params={route.match.params}
      query={route.match.query}
      setDirty={router.setDirty}
    />
  );
}

export type ShellProps = Omit<TopbarProps, 'onOpenPalette' | 'onOpenHelp'> & {
  router: Router;
  groups: readonly NavGroup[];
  resolved: Resolved;
  entryOf: (id: string) => PageEntry<PageComponent> | undefined;
  conn: ConnState;
  api: ApiClient;
  can: (permission: string) => boolean;
  entries: readonly PageEntry<PageComponent>[];
  onRetryNow: () => void;
  platform: string;
  shortcuts: boolean;
  announce: (text: string) => void;
  notices?: ReactNode;
};

export function Shell(props: ShellProps) {
  const t = useT();
  const label = useNavLabel();
  const { router, groups, resolved } = props;
  const [overlay, setOverlay] = useState<'none' | 'palette' | 'dialog'>('none');
  const [help, setHelp] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const recents = useRef(createRecents(sessionStorage));
  const keymap = useRef(
    createKeymap({ platform: props.platform, now: Date.now, shortcuts: () => props.shortcuts }),
  ).current;

  // Route change: the heading takes focus (or the main region when the page has none yet), the title changes, one polite announcement.
  // Lazy pages and their own loading states mount the heading after the route flips, so wait for it before focusing.
  useEffect(() => {
    if (resolved.kind !== 'page') return;
    const title = label(resolved.route.titleKey);
    document.title = [title, props.adminTitle].filter((part) => part !== '').join(' - ');
    props.announce(t('shell.page_opened', { title }));
    recents.current.push(resolved.route.id);
    let cancelled = false;
    const focusHeading = (): boolean => {
      if (cancelled) return false;
      const heading = document.querySelector<HTMLElement>('[data-page-heading]');
      if (heading !== null) {
        heading.focus();
        return true;
      }
      return false;
    };
    if (focusHeading()) return;
    const main = mainRef.current;
    if (main === null) return;
    const observer = new MutationObserver(() => {
      if (focusHeading()) observer.disconnect();
    });
    observer.observe(main, { childList: true, subtree: true });
    const timer = window.setTimeout(() => {
      observer.disconnect();
      if (!focusHeading()) mainRef.current?.focus();
    }, 3000);
    return () => {
      cancelled = true;
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [resolved, t, label, props.adminTitle, props.announce]);

  const go = useCallback(
    (route: string) => {
      void router.to(route);
    },
    [router],
  );

  // Palette entries that pages offer (for example one per plugin settings form), fetched once with the member's own permissions.
  const [extra, setExtra] = useState<readonly Candidate[]>([]);
  useEffect(() => {
    const abort = new AbortController();
    const context = { api: props.api, can: props.can, t, label, signal: abort.signal };
    void Promise.allSettled(props.entries.map((e) => e.palette?.(context) ?? Promise.resolve([]))).then((results) => {
      if (!abort.signal.aborted) setExtra(results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])));
    });
    return () => abort.abort();
  }, [props.api, props.can, props.entries, t, label]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const ctx: KeyContext = {
        typing: isTypingTarget(event.target as HTMLElement | null),
        overlay: help ? 'dialog' : overlay,
        hasSearch: document.querySelector('[data-page-search]') !== null,
      };
      const action = keymap(event, ctx);
      if (action === null) return;
      event.preventDefault();
      if (action === 'palette') setOverlay((o) => (o === 'palette' ? 'none' : 'palette'));
      else if (action === 'help') setHelp(true);
      else if (action === 'close-overlay') {
        setHelp(false);
        setOverlay('none');
      } else if (action === 'focus-search') document.querySelector<HTMLElement>('[data-page-search]')?.focus();
      else if (action.startsWith('go-')) {
        const target = groups.find((g) => g.id === action.slice(3))?.items.find((i) => i.available);
        if (target) go(target.route);
      }
      // save and row actions belong to the page: it listens for the same keys through its own registered handlers
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keymap, overlay, help, groups, go]);

  const home = firstAllowed(groups);
  return (
    <>
      <a className="ds-skip" href="#main-content">
        {t('shell.skip_main')}
      </a>
      <a className="ds-skip" href="#main-navigation">
        {t('shell.skip_nav')}
      </a>
      <Topbar {...props} onOpenPalette={() => setOverlay('palette')} onOpenHelp={() => setHelp(true)} />
      <div className="ds-shell-body">
        <Sidebar groups={groups} currentRoute={router.path} base={router.base} onGo={go} />
        <main id="main-content" ref={mainRef} tabIndex={-1}>
          <section aria-label={t('shell.notices')}>
            <ConnectionBanner conn={props.conn} onRetryNow={props.onRetryNow} />
            {props.notices}
          </section>
          <Guard resolved={resolved} home={home} onGo={go}>
            {(page) => (
              <PageHost
                entry={props.entryOf(page.route.id)}
                route={page}
                router={router}
                context={{
                  api: props.api,
                  can: props.can,
                  announce: props.announce,
                  href: (r) => `${router.base}${r}`,
                  go,
                }}
              />
            )}
          </Guard>
        </main>
      </div>
      <PaletteView
        open={overlay === 'palette'}
        candidates={[...pageCandidates(groups, label), ...extra]}
        recents={recents.current}
        onRun={(route) => {
          setOverlay('none');
          go(route);
        }}
        onClose={() => setOverlay('none')}
      />
      <HelpView
        open={help}
        platform={props.platform}
        shortcuts={props.shortcuts}
        preferencesHref={router.href('account.preferences')}
        onClose={() => setHelp(false)}
      />
    </>
  );
}
