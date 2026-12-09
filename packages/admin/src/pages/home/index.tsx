import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner, Button, EmptyState, PageHeader, Skeleton, Stack, StatusPill } from '../../kit/index.ts';
import { ALLOWED_SET } from '../../screens/allowed.ts';
import { ScreenRenderer } from '../../screens/render.tsx';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import {
  checklist,
  columnsFor,
  needsAttention,
  pageState,
  placeWidgets,
  type Step,
  showWelcome,
  type Widget,
  type WidgetState,
} from './model.ts';
import { WidgetGrid } from './widget-grid.tsx';

type NavAnswer = {
  contributions?: {
    'home.widgets'?: Widget[];
    'setup.checklist'?: { id: string; title_key: string; done?: boolean }[];
  };
};

export default function HomePage({ signal, api, can, go, href, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const gridRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(960);
  const [nav, setNav] = useState<NavAnswer | null>(null);
  const [error, setError] = useState(false);
  const [widgetTrees, setWidgetTrees] = useState<Record<string, unknown>>({});
  const [widgetStates, setWidgetStates] = useState<Record<string, WidgetState>>({});
  const [failedChecks, setFailedChecks] = useState<number | null>(null);
  const [productCount, setProductCount] = useState<number | null>(null);

  useEffect(() => {
    const el = gridRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const body = await api.get<NavAnswer>('/api/admin/navigation', { signal });
        if (!cancelled) setNav(body);
      } catch {
        if (!cancelled) setError(true);
      }
      try {
        const doctor = await api.get<{ summary?: { failed?: number } }>('/api/system/doctor', { signal });
        if (!cancelled) setFailedChecks(doctor.summary?.failed ?? 0);
      } catch {
        if (!cancelled) setFailedChecks(null);
      }
      if (can('catalog:read')) {
        try {
          const products = await api.get<{ items?: unknown[] }>('/plugins/catalog/products?limit=1', { signal });
          if (!cancelled) setProductCount(Array.isArray(products.items) ? products.items.length : 0);
        } catch {
          if (!cancelled) setProductCount(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, can, signal]);

  const permissions = useMemo(() => {
    const set = new Set<string>();
    // The shell can() is the source; rebuild a set for the pure model from known checks.
    for (const p of ['system:read', 'setting:read', 'catalog:read', 'orders:read', 'screen:read', 'plugin:read']) {
      if (can(p)) set.add(p);
    }
    return set;
  }, [can]);

  const columns = columnsFor(width);
  const widgets = nav?.contributions?.['home.widgets'] ?? [];
  const placed = placeWidgets(widgets, permissions, label, columns);
  const attention = needsAttention({ failedChecks, emptyRequiredSettings: null }, permissions);
  const welcome = showWelcome(productCount, permissions);
  const page = pageState(placed, widgetStates);
  const steps: Step[] = (nav?.contributions?.['setup.checklist'] ?? []).map((s) => ({
    id: s.id,
    title_key: s.title_key,
    done: s.done === true,
  }));
  const setup = checklist(steps);

  const placedIds = placed.map((p) => p.widget.id).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: placedIds is the intentional membership trigger
  useEffect(() => {
    let cancelled = false;
    for (const item of placed) {
      const w = item.widget;
      if (w.kind !== 'screen' || !w.plugin || !w.screen_id) continue;
      setWidgetStates((s) => {
        if (s[w.id]) return s;
        return { ...s, [w.id]: { status: 'loading' } };
      });
      void api
        .get<{ tree: unknown }>(
          `/api/admin/plugin-screens/${encodeURIComponent(w.plugin)}/${encodeURIComponent(w.screen_id)}`,
          { signal },
        )
        .then((body) => {
          if (cancelled) return;
          setWidgetTrees((prev) => ({ ...prev, [w.id]: body.tree }));
          setWidgetStates((s) => ({ ...s, [w.id]: { status: 'ready' } }));
        })
        .catch((err) => {
          if (cancelled) return;
          void err;
          setWidgetStates((s) => ({ ...s, [w.id]: { status: 'error' } }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [api, placed, placedIds, signal]);

  if (error) {
    return <Banner title={t('home.load_failed')} tone="danger" />;
  }
  if (nav === null) {
    return <Skeleton label={t('home.loading')} />;
  }

  const shortcuts = [
    can('catalog:read')
      ? { id: 'catalog', href: '/sell/catalog/products-list', label: t('home.shortcut_catalog') }
      : null,
    can('plugin:read') || can('system:read')
      ? { id: 'plugins', href: '/platform/plugins', label: t('home.shortcut_plugins') }
      : null,
    can('system:read') ? { id: 'health', href: '/platform/health', label: t('home.shortcut_health') } : null,
    can('setting:read') ? { id: 'settings', href: '/platform/settings', label: t('home.shortcut_settings') } : null,
  ].filter((x): x is { id: string; href: string; label: string } => x !== null);

  return (
    <Stack gap="4">
      <PageHeader title={t('nav.home')} description={t('home.lead')} />
      <section className="ds-status-row" aria-label={t('home.status_region')}>
        {failedChecks === null ? (
          <StatusPill tone="neutral">{t('home.status_health_unknown')}</StatusPill>
        ) : failedChecks > 0 ? (
          <StatusPill tone="danger" onClick={() => go('/platform/health')}>
            {t('home.status_health_failed', { count: failedChecks })}
          </StatusPill>
        ) : (
          <StatusPill tone="success">{t('home.status_health_ok')}</StatusPill>
        )}
        {setup.total > 0 ? (
          setup.allDone ? (
            <StatusPill tone="success">{t('home.status_setup_done')}</StatusPill>
          ) : (
            <StatusPill tone="accent">
              {t('home.status_setup_next', {
                done: String(setup.done),
                total: String(setup.total),
                next: setup.next ? label(setup.next.title_key) : '',
              })}
            </StatusPill>
          )
        ) : null}
        {productCount === 0 && permissions.has('catalog:read') ? (
          <StatusPill tone="warning" onClick={() => go('/sell/catalog/products-list')}>
            {t('home.status_catalog_empty')}
          </StatusPill>
        ) : productCount !== null && productCount > 0 ? (
          <StatusPill tone="neutral">{t('home.status_catalog_ready')}</StatusPill>
        ) : null}
      </section>
      {shortcuts.length > 0 ? (
        <section className="ds-status-row" aria-label={t('home.shortcuts_region')}>
          {shortcuts.map((s) => (
            <StatusPill key={s.id} tone="accent" onClick={() => go(s.href)}>
              {s.label}
            </StatusPill>
          ))}
        </section>
      ) : null}
      {page.failed > 0 ? <Banner title={t('home.widget_failed', { count: page.failed })} tone="warning" /> : null}
      {attention.length > 0 ? (
        <section aria-label={t('home.attention_region')}>
          <h2>{t('home.attention_title')}</h2>
          <ul>
            {attention.map((item) => (
              <li key={item.id}>
                <Button type="button" onClick={() => go(item.href)}>
                  {item.id === 'doctor'
                    ? t('home.attention.doctor', { count: item.count })
                    : t('home.attention.settings', { count: item.count })}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {welcome ? (
        <Banner title={t('home.welcome')} tone="info">
          <Button type="button" onClick={() => go('/sell/catalog/products-list')}>
            {t('home.welcome_action')}
          </Button>
        </Banner>
      ) : null}
      <div ref={gridRef}>
        {page.nothing && attention.length === 0 && !welcome ? (
          <EmptyState title={t('home.hm_04_heading')} description={t('home.hm_04_body')} />
        ) : (
          <WidgetGrid
            placed={placed}
            label={t('home.widgets_region')}
            childrenFor={(item) => {
              const st = widgetStates[item.widget.id];
              if (!st || st.status === 'loading') return <Skeleton label={t('home.loading')} />;
              if (st.status === 'error') {
                return (
                  <Banner title={t('home.widget_error')} tone="danger">
                    <Button
                      type="button"
                      onClick={() => {
                        setWidgetStates((s) => {
                          const next = { ...s };
                          delete next[item.widget.id];
                          return next;
                        });
                        setWidgetTrees((s) => {
                          const next = { ...s };
                          delete next[item.widget.id];
                          return next;
                        });
                      }}
                    >
                      {t('home.retry')}
                    </Button>
                  </Banner>
                );
              }
              const tree = widgetTrees[item.widget.id];
              if (!tree) return null;
              return (
                <ScreenRenderer
                  tree={tree}
                  allowed={ALLOWED_SET}
                  pack={{}}
                  params={{}}
                  preview={false}
                  go={go}
                  href={href}
                  t={t}
                  announce={announce}
                />
              );
            }}
          />
        )}
      </div>
    </Stack>
  );
}
