import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { MfaView } from './auth/mfa-view.tsx';
import { createSessionStore } from './auth/session-store.ts';
import type { Method } from './auth/sign-in-machine.ts';
import { SignInView } from './auth/sign-in-view.tsx';
import { ADMIN_TITLE, DOCS_URL } from './brand/index.ts';
import { usePreference } from './i18n/preferences.ts';
import { Banner, Button, Skeleton, Stack } from './kit/index.ts';
import { type ApiClient, ApiError, createApi } from './lib/api.ts';
import { loadConfig } from './lib/config.ts';
import { registry } from './pages/registry.ts';
import { MfaEnroll } from './pages/security/mfa-enroll.tsx';
import { type BootDeps, type BootResult, boot } from './shell/boot.ts';
import { INITIAL as CONN_INITIAL, nextConn } from './shell/connection.ts';
import { BootFailureView } from './shell/connection-view.tsx';
import { buildNav } from './shell/nav-model.ts';
import { createRouter, normalizeBase, type Resolved } from './shell/router.ts';
import { CORE_ROUTES, mergeRoutes } from './shell/routes.ts';
import { Shell } from './shell/shell.tsx';
import { useT } from './shell/use-t.ts';

type Screen =
  | { name: 'connecting' }
  | {
      name: 'failed';
      result: Extract<
        BootResult,
        {
          kind:
            | 'config-missing'
            | 'unreachable'
            | 'wrong-server'
            | 'origin-not-allowed'
            | 'setup-incomplete'
            | 'version-mismatch';
        }
      >;
    }
  | { name: 'sign-in' }
  | { name: 'verify'; challenge: string; methods: readonly Method[] }
  | { name: 'enroll'; result: Extract<BootResult, { kind: 'enroll' }> }
  | { name: 'ready'; result: Extract<BootResult, { kind: 'ready' }> };

const SUPPORTED_API_VERSIONS = ['0'] as const;

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function App() {
  const t = useT();
  const store = useMemo(() => createSessionStore(sessionStorage), []);
  const [screen, setScreen] = useState<Screen>({ name: 'connecting' });
  const [conn, dispatchConn] = useReducer(nextConn, CONN_INITIAL);
  const [announcement, announce] = useState('');
  const api = useRef<ApiClient | null>(null);
  const apiBase = useRef('');
  const [slow, setSlow] = useState(false);

  const run = useCallback(async () => {
    setScreen({ name: 'connecting' });
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), 3000);
    const tracked: typeof fetch = (input, init) =>
      fetch(input, init).then(
        (r) => {
          dispatchConn({ type: 'request-ok' });
          return r;
        },
        (e) => {
          // Page/route aborts are expected; they must not flip the shell into "reconnecting".
          if (isAbortError(e)) throw e;
          dispatchConn({ type: 'request-failed' });
          throw e;
        },
      );
    const deps: BootDeps = {
      supported: SUPPORTED_API_VERSIONS,
      loadConfig: async () => {
        try {
          const config = await loadConfig(tracked);
          apiBase.current = config.api_base;
          api.current = createApi({
            apiBase: config.api_base,
            getToken: store.getToken,
            fetchImpl: tracked,
            onUnauthorized: store.clear,
          });
          return { apiBase: config.api_base, sameOrigin: config.same_origin };
        } catch {
          return null;
        }
      },
      // The probe is a bare fetch with no credentials: nothing secret goes to an address that has not proven it is this product.
      probe: (signal) =>
        tracked(`${apiBase.current}/api/admin/probe`, { signal, credentials: 'omit' }).then((r) =>
          r.json().catch(() => null),
        ),
      hasToken: () => store.restore(),
      session: (signal) => {
        const client = api.current;
        if (client === null) throw new Error('API client missing');
        return client.get('/api/admin/session', { signal });
      },
      navigation: (signal) => {
        const client = api.current;
        if (client === null) throw new Error('API client missing');
        return client.get('/api/admin/navigation', { signal });
      },
      clearToken: store.clear,
    };
    const result = await boot(deps);
    clearTimeout(timer);
    setSlow(false);
    if (result.kind === 'ready') setScreen({ name: 'ready', result });
    else if (result.kind === 'sign-in') setScreen({ name: 'sign-in' });
    else if (result.kind === 'enroll') setScreen({ name: 'enroll', result });
    else setScreen({ name: 'failed', result });
  }, [store]);
  useEffect(() => {
    void run();
  }, [run]);

  useEffect(
    () =>
      store.subscribe(() => {
        if (!store.has()) setScreen((s) => (s.name === 'ready' || s.name === 'enroll' ? { name: 'sign-in' } : s));
      }),
    [store],
  );

  useEffect(() => {
    if (conn.status !== 'retrying') return;
    const timer = setTimeout(() => {
      void fetch(`${apiBase.current}/api/admin/probe`, { credentials: 'omit' }).then(
        () => dispatchConn({ type: 'request-ok' }),
        () => dispatchConn({ type: 'request-failed' }),
      );
    }, conn.delayMs);
    return () => clearTimeout(timer);
  }, [conn]);
  useEffect(() => {
    const off = () => dispatchConn({ type: 'browser-offline' });
    const on = () => dispatchConn({ type: 'browser-online' });
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    return () => {
      window.removeEventListener('offline', off);
      window.removeEventListener('online', on);
    };
  }, []);
  useEffect(() => {
    if (conn.status === 'online' && conn.restored) announce(t('connection.restored'));
  }, [conn, t]);

  const host = (() => {
    try {
      return new URL(apiBase.current || location.origin).host;
    } catch {
      return location.host;
    }
  })();
  const send = (path: string) => async (body: unknown) => {
    try {
      const client = api.current;
      if (client === null) return { status: 0, body: null };
      return { status: 200, body: await client.post(path, body) };
    } catch (error) {
      if (error instanceof ApiError) {
        return {
          status: error.status,
          body: { error: { code: error.code, details: error.details } },
          retryAfterSeconds: error.retryAfterSeconds,
        };
      }
      return { status: 0, body: null };
    }
  };

  return (
    <>
      <div role="status" aria-live="polite" className="ds-sr-only">
        {announcement}
      </div>
      {screen.name === 'connecting' ? (
        <Stack gap="4">
          <Skeleton label={t('connection.connecting', { host })} />
          <p role="status">{slow ? t('connection.still_connecting') : t('connection.connecting', { host })}</p>
        </Stack>
      ) : null}
      {screen.name === 'failed' ? (
        <BootFailureView
          result={screen.result}
          host={host}
          origin={location.origin}
          setupUrl={`${apiBase.current}/setup`}
          onRetry={() => void run()}
        />
      ) : null}
      {screen.name === 'sign-in' ? (
        <SignInView
          send={send('/api/auth/sign-in')}
          store={store}
          onSignedIn={() => void run()}
          onNeedsVerify={(challenge, methods) => setScreen({ name: 'verify', challenge, methods })}
        />
      ) : null}
      {screen.name === 'verify' ? (
        <MfaView
          challenge={screen.challenge}
          methods={screen.methods}
          send={send('/api/auth/mfa/verify')}
          store={store}
          onSignedIn={() => void run()}
          onRestart={() => setScreen({ name: 'sign-in' })}
        />
      ) : null}
      {screen.name === 'enroll' && api.current !== null ? (
        <Stack gap="4">
          <Banner tone="warning" title={t('auth.enroll_title')}>
            {t('auth.enroll_body')}
          </Banner>
          <MfaEnroll account={screen.result.session.identity.email} api={api.current} onDone={() => void run()} />
          <Button
            variant="secondary"
            onClick={() => {
              void api.current?.post('/api/auth/sign-out').finally(() => store.clear());
            }}
          >
            {t('shell.user_sign_out')}
          </Button>
        </Stack>
      ) : null}
      {screen.name === 'ready' && api.current !== null ? (
        <ReadyShell
          result={screen.result}
          api={api.current}
          host={host}
          conn={conn}
          onRetryNow={() => dispatchConn({ type: 'retry-now' })}
          announce={announce}
          onSignOut={() => {
            const client = api.current;
            void (client === null ? Promise.resolve() : client.post('/api/auth/sign-out')).finally(() => store.clear());
          }}
        />
      ) : null}
    </>
  );
}

function ReadyShell({
  result,
  api,
  host,
  conn,
  onRetryNow,
  announce,
  onSignOut,
}: {
  result: Extract<BootResult, { kind: 'ready' }>;
  api: ApiClient;
  host: string;
  conn: Parameters<typeof Shell>[0]['conn'];
  onRetryNow: () => void;
  announce: (text: string) => void;
  onSignOut: () => void;
}) {
  const t = useT();
  const shortcuts = usePreference('shortcuts');
  const { session } = result;
  const can = useCallback(
    (permission: string) => session.superuser || session.permissions.includes(permission),
    [session],
  );
  const table = useMemo(() => mergeRoutes(CORE_ROUTES, registry.table), []);
  const groups = useMemo(
    () => buildNav(result.navigation, (route) => CORE_ROUTES.some((r) => r.pattern === route) || registry.has(route)),
    [result.navigation],
  );
  const router = useMemo(
    () =>
      createRouter({
        win: window,
        base: normalizeBase(document.documentElement.dataset.base),
        table,
        can,
        confirmLeave: () => Promise.resolve(window.confirm(`${t('generic.leave_title')}\n${t('generic.leave_body')}`)),
      }),
    [table, can, t],
  );
  const [resolved, setResolved] = useState<Resolved>(router.current);
  useEffect(() => {
    return router.subscribe(setResolved);
  }, [router]);
  const canOpen = (routeId: string) => {
    const route = table.find((r) => r.id === routeId);
    return route !== undefined && (route.permission === undefined || can(route.permission));
  };
  return (
    <Shell
      router={router}
      groups={groups}
      resolved={resolved}
      entryOf={(id) => registry.entries.find((e) => e.id === id)}
      conn={conn}
      api={api}
      can={can}
      entries={registry.entries}
      onRetryNow={onRetryNow}
      platform={navigator.platform}
      shortcuts={shortcuts}
      announce={announce}
      adminTitle={ADMIN_TITLE}
      docsUrl={DOCS_URL}
      storeName={session.store.name ?? ''}
      host={host}
      email={session.identity.email}
      canOpen={canOpen}
      onGo={(route) => void router.to(route)}
      onSignOut={onSignOut}
    />
  );
}
