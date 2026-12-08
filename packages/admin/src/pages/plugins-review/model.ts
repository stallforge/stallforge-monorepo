import { describeCapability, sortByRisk } from '../plugins/capabilities.ts';

const COLLAPSE_AT = 12;
export const CAPABILITY_TOP_N = 5;
const HEX64 = /^[0-9a-f]{64}$/;
export const BUNDLE_MAX_BYTES = 9 * 1024 * 1024;

export type ConfirmDependency = {
  name: string;
  version: string;
  capabilities: string[];
  network_domains: string[];
};

export type Confirm = {
  capabilities: string[];
  network_domains: string[];
  dependencies: ConfirmDependency[];
  unreviewed: boolean;
};

export type PaymentOrigins = {
  script: readonly string[];
  frame: readonly string[];
  connect: readonly string[];
};

export type ReviewDependency = {
  name: string;
  range?: string;
  state: 'installed' | 'will_install' | 'missing' | string;
  version?: string | null;
  reviewed?: boolean;
  capabilities?: readonly string[];
  network_domains?: readonly string[];
};

export type ReviewBlocked = {
  reason?: string;
  code?: string;
  message: string;
} | null;

export type Review = {
  plugin: {
    name: string;
    version: string;
    summary?: string | null;
    license?: string | null;
    type?: string | null;
    sdk?: string | null;
  };
  registry?: { id: string; name?: string; kind?: string; index_version?: number } | null;
  compat: { ok: boolean; range: string | null; sdk_version: string | null };
  reviewed: boolean;
  capabilities: readonly string[];
  network_domains: readonly string[];
  payment_origins: PaymentOrigins;
  dependencies: readonly ReviewDependency[];
  unreviewed_gate: {
    needed: boolean;
    available: boolean;
    setting_on: boolean;
    node_ok: boolean;
    node_version: string | null;
    reason: string | null;
  };
  author?: { signature: string; key_fingerprint: string | null };
  source?: { kind?: string; file_name?: string } | null;
  files?: { count: number; bytes: number };
  download: { bytes: number | null; sha256: string | null };
  installed?: { version: string } | null;
  blocked: ReviewBlocked;
  confirm_required: {
    capabilities: readonly string[];
    network_domains: readonly string[];
    dependencies: readonly ConfirmDependency[];
    unreviewed: boolean;
  };
  old_code_stays_in_memory?: boolean;
  capability_change?: { added: readonly string[]; removed: readonly string[] };
  trust_change?: { from: string; to: string } | null;
  upgrade?: { version: string; registry_id: string; reviewed?: boolean } | null;
};

export type ConfirmRequired = Review['confirm_required'];

export function confirmFrom(review: Review, unreviewedTicked: boolean): Confirm {
  const need = review.confirm_required;
  return {
    capabilities: [...need.capabilities],
    network_domains: [...need.network_domains],
    dependencies: need.dependencies.map((d) => ({
      name: d.name,
      version: d.version,
      capabilities: [...d.capabilities],
      network_domains: [...d.network_domains],
    })),
    unreviewed: need.unreviewed && unreviewedTicked,
  };
}

export type Gate =
  | { kind: 'ready' }
  | {
      kind: 'blocked';
      reason: 'setting_off' | 'node_old' | 'sdk' | 'other';
      code: string;
      message: string;
      params: Record<string, string>;
    };

function blockedReason(review: Review): string | null {
  const blocked = review.blocked;
  if (blocked) {
    return blocked.reason ?? blocked.code ?? null;
  }
  if (!review.compat.ok) return 'incompatible_sdk';
  return null;
}

export function gateOf(review: Review): Gate {
  const code = blockedReason(review);
  if (code === null) return { kind: 'ready' };
  const message = review.blocked?.message ?? '';
  if (code === 'unreviewed_setting_off') {
    return { kind: 'blocked', reason: 'setting_off', code, message, params: {} };
  }
  if (code === 'unreviewed_node_too_old') {
    return {
      kind: 'blocked',
      reason: 'node_old',
      code,
      message,
      params: { version: review.unreviewed_gate.node_version ?? '' },
    };
  }
  if (code === 'incompatible_sdk') {
    return {
      kind: 'blocked',
      reason: 'sdk',
      code,
      message,
      params: {
        range: review.compat.range ?? '',
        version: review.compat.sdk_version ?? '',
      },
    };
  }
  return { kind: 'blocked', reason: 'other', code, message, params: {} };
}

export function canSubmit(review: Review, ticked: boolean, busy: boolean): boolean {
  if (busy) return false;
  if (gateOf(review).kind !== 'ready') return false;
  if (review.confirm_required.unreviewed && !ticked) return false;
  return true;
}

/** First six and last two hex characters joined by three dots; empty when not a 64-char lowercase hex. */
export function shortHash(value: string | null | undefined): string {
  if (typeof value !== 'string' || !HEX64.test(value)) return '';
  return `${value.slice(0, 6)}...${value.slice(-2)}`;
}

export type CapabilityView = {
  id: string;
  labelKey: string;
  isNew: boolean;
};

export type DependencyView = {
  name: string;
  range: string;
  version: string;
  stateKey: string;
};

export type ReviewView = {
  name: string;
  version: string;
  trust: 'reviewed' | 'unreviewed';
  capabilities: CapabilityView[];
  capabilityTotal: number;
  capabilitiesCollapsed: boolean;
  dependencies: DependencyView[];
  networkDomains: string[];
  paymentOrigins: { script: string[]; frame: string[]; connect: string[] };
  downloadBytes: number | null;
  shortHash: string;
  fullHash: string;
  removedCapabilities: string[];
  newCapabilityCount: number;
  none: {
    capabilities: boolean;
    dependencies: boolean;
    network: boolean;
    payment: boolean;
  };
};

function depStateKey(state: string): string {
  if (state === 'installed') return 'ui.pluginsReview.dep.installed';
  if (state === 'will_install') return 'ui.pluginsReview.dep.will_install';
  if (state === 'missing') return 'ui.pluginsReview.dep.missing';
  return 'ui.pluginsReview.dep.missing';
}

export function newCapabilityCount(review: Review): number {
  return review.capability_change?.added?.length ?? 0;
}

export function viewOf(review: Review): ReviewView {
  const added = new Set(review.capability_change?.added ?? []);
  const sorted = sortByRisk(review.capabilities);
  const collapsed = sorted.length > COLLAPSE_AT;
  const capabilities: CapabilityView[] = sorted.map((id) => {
    const info = describeCapability(id);
    return { id, labelKey: info.labelKey, isNew: added.has(id) };
  });
  const dependencies: DependencyView[] =
    review.dependencies.length === 0
      ? []
      : review.dependencies.map((dep) => ({
          name: dep.name,
          range: dep.range ?? '',
          version: dep.version ?? '',
          stateKey: depStateKey(dep.state),
        }));
  const origins = review.payment_origins ?? { script: [], frame: [], connect: [] };
  const hash = review.download?.sha256 ?? null;
  const short = shortHash(hash);
  return {
    name: review.plugin.name,
    version: review.plugin.version,
    trust: review.reviewed ? 'reviewed' : 'unreviewed',
    capabilities,
    capabilityTotal: sorted.length,
    capabilitiesCollapsed: collapsed,
    dependencies,
    networkDomains: [...(review.network_domains ?? [])],
    paymentOrigins: {
      script: [...(origins.script ?? [])],
      frame: [...(origins.frame ?? [])],
      connect: [...(origins.connect ?? [])],
    },
    downloadBytes: review.download?.bytes ?? null,
    shortHash: short,
    fullHash: short ? (hash ?? '') : '',
    removedCapabilities: [...(review.capability_change?.removed ?? [])],
    newCapabilityCount: newCapabilityCount(review),
    none: {
      capabilities: sorted.length === 0,
      dependencies: review.dependencies.length === 0,
      network: (review.network_domains ?? []).length === 0,
      payment:
        (origins.script?.length ?? 0) === 0 &&
        (origins.frame?.length ?? 0) === 0 &&
        (origins.connect?.length ?? 0) === 0,
    },
  };
}

export type StepKey = 'download' | 'check' | 'enable';
export type StepState = 'pending' | 'active' | 'done' | 'failed';

export function stepsFor(
  phase: 'idle' | 'working' | 'done' | 'failed',
  failedCode?: string,
): { key: StepKey; state: StepState }[] {
  const keys: StepKey[] = ['download', 'check', 'enable'];
  if (phase === 'idle') return keys.map((key) => ({ key, state: 'pending' as const }));
  if (phase === 'working') {
    return keys.map((key, i) => ({ key, state: i === 0 ? ('active' as const) : ('pending' as const) }));
  }
  if (phase === 'done') return keys.map((key) => ({ key, state: 'done' as const }));
  const failedAt: StepKey =
    failedCode === 'registry_unavailable' ? 'download' : failedCode === 'activation_failed' ? 'enable' : 'check';
  const at = keys.indexOf(failedAt);
  return keys.map((key, i) => ({
    key,
    state: i < at ? ('done' as const) : i === at ? ('failed' as const) : ('pending' as const),
  }));
}

const HASH_MISMATCH_REASONS = new Set(['bundle_hash_mismatch', 'entry_mismatch', 'bad_author_signature']);

/** Map a refusal reason (or closed-list code) to a locale key. */
export function errorKeyFor(reason: string | null | undefined, code?: string | null): string {
  const value = reason || code || '';
  if (HASH_MISMATCH_REASONS.has(value)) return 'ui.pluginsReview.error.hash_mismatch';
  if (value === '') return 'ui.pluginsReview.error.unknown';
  return `ui.pluginsReview.error.${value}`;
}

export class BundleTooLargeError extends Error {
  readonly code = 'bundle_too_large';
  constructor() {
    super('bundle_too_large');
    this.name = 'BundleTooLargeError';
  }
}

/** Encode bytes as base64 in chunks; refuse input over 9 MiB. */
export function bundleToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength > BUNDLE_MAX_BYTES) throw new BundleTooLargeError();
  // Prefer Buffer when present (Node tests); browsers fall through to chunked btoa.
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function queryValue(query: Record<string, string | string[] | undefined>, key: string): string | null {
  const raw = query[key];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0];
  return null;
}

export function registryIdFromQuery(query: Record<string, string | string[] | undefined>): string | null {
  const raw = queryValue(query, 'registry');
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.includes('/') || trimmed.includes('://')) return null;
  return trimmed;
}

export function modeFromQuery(query: Record<string, string | string[] | undefined>): 'install' | 'upgrade' {
  return queryValue(query, 'mode') === 'upgrade' ? 'upgrade' : 'install';
}
