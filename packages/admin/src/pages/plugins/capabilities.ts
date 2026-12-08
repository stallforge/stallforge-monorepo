/** Capability ids ordered highest risk first. Every manifest capability appears once. */
export const RISK_ORDER = [
  'network:fetch_dynamic',
  'sessions:customer',
  'network:fetch',
  'plugins:call',
  'slots:call',
  'crypto:use',
  'data:own',
  'inbound:use',
  'jobs:register',
  'events:subscribe',
  'events:emit',
  'audit:write',
  'settings:read',
  'numbers:use',
  'i18n:read',
] as const;

export type CapabilityId = (typeof RISK_ORDER)[number];

export type CapabilityInfo = {
  id: CapabilityId | string;
  labelKey: string;
  risk: number;
};

/** Locale key for a capability id (`:` → `_`). */
export function capabilityLabelKey(id: string): string {
  return `ui.plugins.cap.${id.replaceAll(':', '_')}`;
}

export function describeCapability(id: string): CapabilityInfo {
  const index = (RISK_ORDER as readonly string[]).indexOf(id);
  const risk = index === -1 ? RISK_ORDER.length : index;
  return { id, labelKey: capabilityLabelKey(id), risk };
}

/** Highest-risk capabilities first; unknown ids sort after known ones by name. */
export function sortByRisk(ids: readonly string[]): string[] {
  return [...ids].sort((a, b) => {
    const ra = describeCapability(a).risk;
    const rb = describeCapability(b).risk;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

/** First `n` highest-risk ids from the list. */
export function topRisk(ids: readonly string[], n: number): string[] {
  return sortByRisk(ids).slice(0, Math.max(0, n));
}
