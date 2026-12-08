import { type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { Banner, Skeleton } from '../kit/index.ts';
import { type ActionDef, outcomeOf, planAction } from './actions.ts';
import { planFetches, runFetches, type SourceState } from './bindings.ts';
import { COMPONENT_MAP, type RenderCtx } from './component-map.tsx';
import { collectSources, normalize, type TreeNode, UNSUPPORTED } from './tree.ts';

const MAX_SOURCES = 16;

export type ScreenRendererProps = {
  tree: unknown;
  allowed: ReadonlySet<string>;
  pack: Record<string, string>;
  params: Record<string, string>;
  preview: boolean;
  locale?: string;
  fetchImpl?: typeof fetch;
  go: (route: string) => void;
  href: (route: string) => string;
  t: (key: string, params?: Record<string, string | number>) => string;
  announce?: (text: string) => void;
};

type SourceMap = Map<string, { status: 'loading' } | SourceState>;

function UnsupportedNode({ name, t }: { name: string; t: ScreenRendererProps['t'] }) {
  return <Banner title={t('screens.unsupported', { name })} tone="warning" />;
}

export function renderNode(node: TreeNode, ctx: RenderCtx): ReactElement {
  if (node.component === UNSUPPORTED) {
    return <UnsupportedNode name={String(node.props?.name ?? '')} t={ctx.t} />;
  }
  const View = COMPONENT_MAP[node.component];
  if (View === undefined) return <UnsupportedNode name={node.component} t={ctx.t} />;
  return (
    <View node={node} ctx={ctx} render={(child) => renderNode(child, { ...ctx, sourcePath: `${ctx.sourcePath}.c` })} />
  );
}

function walkRender(node: TreeNode, ctx: RenderCtx, path: string): ReactNode {
  const next: RenderCtx = { ...ctx, sourcePath: path };
  if (node.component === UNSUPPORTED) {
    return <UnsupportedNode name={String(node.props?.name ?? '')} t={ctx.t} />;
  }
  const View = COMPONENT_MAP[node.component];
  if (View === undefined) return <UnsupportedNode name={node.component} t={ctx.t} />;
  let childIndex = 0;
  return <View node={node} ctx={next} render={(child) => walkRender(child, next, `${path}.${childIndex++}`)} />;
}

export function ScreenRenderer({
  tree,
  allowed,
  pack,
  params,
  preview,
  locale = 'en',
  fetchImpl = fetch,
  go,
  href,
  t,
  announce,
}: ScreenRendererProps) {
  const normalized = useMemo(() => normalize(tree, allowed), [tree, allowed]);
  const sources = useMemo(() => (normalized.root ? collectSources(normalized.root) : new Map()), [normalized.root]);
  const planned = useMemo(() => planFetches(sources, params, MAX_SOURCES), [sources, params]);
  const [states, setStates] = useState<SourceMap>(() => new Map());
  const [tick, setTick] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is the intentional retry trigger
  useEffect(() => {
    const controller = new AbortController();
    const loading: SourceMap = new Map();
    for (const plan of planned.plans) loading.set(plan.id, { status: 'loading' });
    for (const err of planned.errors) loading.set(err.id, { status: 'error', code: 'network' });
    setStates(loading);

    const fetcher = async (url: string, init: { method: 'GET'; signal: AbortSignal }) => {
      const res = await fetchImpl(url, { method: init.method, signal: init.signal, credentials: 'include' });
      return { ok: res.ok, status: res.status, json: () => res.json() };
    };

    void runFetches(planned.plans, fetcher, controller.signal).then((ready) => {
      if (controller.signal.aborted) return;
      setStates((prev) => {
        const next = new Map(prev);
        for (const [id, state] of ready) next.set(id, state);
        return next;
      });
    });

    return () => controller.abort();
  }, [planned, fetchImpl, tick]);

  const retry = useCallback((sourceKey: string) => {
    setTick((n) => n + 1);
    void sourceKey;
  }, []);

  const run = useCallback(
    async (action: unknown, row: unknown) => {
      if (preview) {
        announce?.(t('screens.preview_actions_off'));
        return;
      }
      if (!action || typeof action !== 'object') return;
      const def = action as ActionDef;
      const plan = planAction(def, row, params, () => crypto.randomUUID());
      if (plan === null) return;
      if (plan.needsConfirm && typeof window !== 'undefined') {
        const ok = window.confirm(def.confirm?.text ?? t('screens.confirm_default'));
        if (!ok) return;
      }
      try {
        const res = await fetchImpl(plan.url, {
          method: plan.method,
          headers: plan.headers,
          body: plan.body,
          credentials: 'include',
        });
        const outcome = await outcomeOf(
          { ok: res.ok, status: res.status, json: () => res.json() },
          {
            ...def,
            successText: typeof def.successText === 'string' ? def.successText : undefined,
          },
        );
        if (outcome.ok && outcome.text) announce?.(outcome.text);
        if (!outcome.ok) announce?.(outcome.text);
      } catch {
        announce?.(t('screens.action_failed'));
      }
    },
    [announce, fetchImpl, params, preview, t],
  );

  if (normalized.root === null) {
    const message = normalized.problems[0]?.message ?? t('screens.invalid_tree');
    return <Banner title={message} tone="danger" />;
  }

  if (states.size === 0 && planned.plans.length > 0) {
    return <Skeleton label={t('screens.loading')} />;
  }

  const ctx: RenderCtx = {
    locale,
    pack,
    params,
    sources: states,
    sourcePath: '0',
    retry,
    run,
    preview,
    go,
    href,
    t,
  };

  return <>{walkRender(normalized.root, ctx, '0')}</>;
}

export { COMPONENT_MAP };
