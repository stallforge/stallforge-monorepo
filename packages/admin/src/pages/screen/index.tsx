import { useEffect, useMemo, useState } from 'react';
import { Banner, Button, EmptyState, PageHeader, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import { ALLOWED_SET } from '../../screens/allowed.ts';
import { ScreenRenderer } from '../../screens/render.tsx';
import type { PageProps } from '../../shell/routes.ts';
import { useT } from '../../shell/use-t.ts';

type LoadState =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'not_found' }
  | { status: 'error' }
  | { status: 'ready'; tree: unknown; pack: Record<string, string> };

function queryParams(query: PageProps['query']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    out[key] = Array.isArray(value) ? (value[0] ?? '') : value;
  }
  return out;
}

export default function ScreenPage({ signal, params, query, api, go, href, announce }: PageProps) {
  const t = useT();
  const plugin = params.plugin ?? '';
  const id = params.id ?? '';
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const pageParams = useMemo(() => {
    const q = queryParams(query);
    if (q.id === undefined && id) q.id = id;
    return q;
  }, [query, id]);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    const treeUrl =
      plugin === 'admin'
        ? `/api/screens/${encodeURIComponent(id)}/published`
        : `/api/admin/plugin-screens/${encodeURIComponent(plugin)}/${encodeURIComponent(id)}`;
    const packUrl = `/api/admin/translations/${encodeURIComponent(plugin)}/en`;

    void (async () => {
      try {
        const [screen, pack] = await Promise.all([
          api.get<{ tree: unknown }>(treeUrl, { signal }),
          plugin === 'admin'
            ? Promise.resolve({ strings: {} as Record<string, string> })
            : api.get<{ strings: Record<string, string> }>(packUrl, { signal }).catch(() => ({ strings: {} })),
        ]);
        if (cancelled) return;
        setState({ status: 'ready', tree: screen.tree, pack: pack.strings ?? {} });
      } catch (error) {
        if (cancelled || signal.aborted) return;
        if (error instanceof ApiError) {
          if (error.status === 403) setState({ status: 'forbidden' });
          else if (error.status === 404) setState({ status: 'not_found' });
          else setState({ status: 'error' });
          return;
        }
        setState({ status: 'error' });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [api, id, plugin, signal]);

  if (state.status === 'loading') {
    return (
      <Stack gap="4">
        <PageHeader title={t('screens.loading_title')} />
        <Skeleton label={t('screens.loading')} />
      </Stack>
    );
  }
  if (state.status === 'forbidden') {
    return <EmptyState title={t('screens.forbidden')} description={t('screens.forbidden_body')} />;
  }
  if (state.status === 'not_found') {
    return (
      <EmptyState
        title={t('screens.not_found')}
        description={t('screens.not_found_body')}
        action={
          <Button type="button" onClick={() => go('/')}>
            {t('screens.back_home')}
          </Button>
        }
      />
    );
  }
  if (state.status === 'error') {
    return (
      <Banner title={t('screens.load_failed')} tone="danger">
        <Button type="button" onClick={() => go(`/screens/${plugin}/${id}`)}>
          {t('screens.retry')}
        </Button>
      </Banner>
    );
  }

  return (
    <ScreenRenderer
      tree={state.tree}
      allowed={ALLOWED_SET}
      pack={state.pack}
      params={pageParams}
      preview={false}
      go={go}
      href={href}
      t={t}
      announce={announce}
      fetchImpl={(input, init) => {
        const url = typeof input === 'string' ? input : String(input);
        // Route relative admin and plugin calls through the shell client so the bearer token is attached.
        if (url.startsWith('/api/') || url.startsWith('/plugins/')) {
          const method = (init?.method ?? 'GET').toUpperCase();
          if (method === 'GET')
            return api.get(url, { signal }).then((body) => new Response(JSON.stringify(body), { status: 200 }));
          if (method === 'POST') {
            return api
              .post(url, init?.body ? JSON.parse(String(init.body)) : undefined, {
                signal,
                idempotencyKey: (init?.headers as Record<string, string> | undefined)?.['idempotency-key'],
              })
              .then((body) => new Response(JSON.stringify(body ?? {}), { status: 200 }));
          }
          if (method === 'PUT') {
            return api
              .put(url, init?.body ? JSON.parse(String(init.body)) : undefined, {
                signal,
                idempotencyKey: (init?.headers as Record<string, string> | undefined)?.['idempotency-key'],
              })
              .then((body) => new Response(JSON.stringify(body ?? {}), { status: 200 }));
          }
          if (method === 'DELETE') {
            return api
              .delete(url, { signal })
              .then((body) => new Response(JSON.stringify(body ?? {}), { status: 200 }));
          }
        }
        return fetch(input, init);
      }}
    />
  );
}
