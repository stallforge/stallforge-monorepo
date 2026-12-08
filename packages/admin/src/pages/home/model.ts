export type Size = 'small' | 'medium' | 'wide';
export type Widget = {
  id: string;
  plugin: string | null;
  kind: 'screen' | 'module' | 'core';
  title_key: string;
  order: number;
  permission: string | null;
  size?: Size;
  screen_id?: string;
};
export type Placed = { widget: Widget; span: number };

const ORDER = { small: 1, medium: 2, wide: Number.POSITIVE_INFINITY } as const;

/** Server order first, then title text so equal orders are stable. A widget without the permission is never placed. */
export function placeWidgets(
  widgets: readonly Widget[],
  permissions: ReadonlySet<string>,
  title: (key: string) => string,
  columns: number,
): Placed[] {
  return widgets
    .filter((w) => w.permission === null || permissions.has(w.permission))
    .sort(
      (a, b) => a.order - b.order || title(a.title_key).localeCompare(title(b.title_key)) || a.id.localeCompare(b.id),
    )
    .map((widget) => ({ widget, span: Math.min(columns, ORDER[widget.size ?? 'medium']) }));
}

/** Matches the grid rule: as many 20rem columns as fit, with a 24 px gap, between one and three. */
export function columnsFor(widthPx: number, remPx = 16): number {
  const column = 20 * remPx;
  const gap = 24;
  return Math.max(1, Math.min(3, Math.floor((widthPx + gap) / (column + gap))));
}

export type Step = { id: string; title_key: string; done: boolean };
export function checklist(steps: readonly Step[]): {
  done: number;
  total: number;
  allDone: boolean;
  next: Step | null;
} {
  const done = steps.filter((s) => s.done).length;
  return {
    done,
    total: steps.length,
    allDone: steps.length > 0 && done === steps.length,
    next: steps.find((s) => !s.done) ?? null,
  };
}

export type Attention = { id: 'doctor' | 'settings'; count: number; href: string };

/** Only counts the member may act on appear. The doctor count needs the system permission, settings needs the setting permission. */
export function needsAttention(
  input: { failedChecks: number | null; emptyRequiredSettings: number | null },
  permissions: ReadonlySet<string>,
): Attention[] {
  const out: Attention[] = [];
  if (input.failedChecks !== null && input.failedChecks > 0 && permissions.has('system:read')) {
    out.push({ id: 'doctor', count: input.failedChecks, href: '/platform/health' });
  }
  if (input.emptyRequiredSettings !== null && input.emptyRequiredSettings > 0 && permissions.has('setting:read')) {
    out.push({ id: 'settings', count: input.emptyRequiredSettings, href: '/platform/settings' });
  }
  return out;
}

/** The welcome block shows for an empty catalog only, and only when the member can open the catalog. */
export const showWelcome = (productCount: number | null, permissions: ReadonlySet<string>): boolean =>
  productCount === 0 && permissions.has('catalog:read');

export type WidgetState = { status: 'loading' | 'ready' | 'error'; empty?: boolean };
/** The page-level banner appears when any widget failed, and the empty page text only when no widget is placed at all. */
export function pageState(
  placed: readonly Placed[],
  states: Readonly<Record<string, WidgetState>>,
): { failed: number; nothing: boolean } {
  return { failed: placed.filter((p) => states[p.widget.id]?.status === 'error').length, nothing: placed.length === 0 };
}
