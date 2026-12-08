import { brand } from '../brand/index.ts';
// Boot: the order is fixed and every step has a name for what went wrong. Nothing here touches the network itself: the
// caller passes the functions, so tests need no server and no browser.
export type AdminConfig = { apiBase: string; sameOrigin: boolean };
export type Probe = {
  product: string;
  api_version: string;
  supported_versions: readonly string[];
  origin_allowed: boolean;
  setup_complete: boolean;
};
export type SessionAnswer = {
  identity: { id: string; email: string; display_name: string };
  permissions: readonly string[];
  roles: readonly string[];
  superuser: boolean;
  mfa: { enrolled: boolean; required: boolean; limited: boolean };
  store: { name: string | null };
};
export type Navigation = { version: number; groups: readonly { id: string; items: readonly unknown[] }[] };

export type BootResult =
  | { kind: 'config-missing' }
  | { kind: 'unreachable'; during: 'probe' | 'session' | 'navigation' }
  | { kind: 'wrong-server' }
  | { kind: 'origin-not-allowed' }
  | { kind: 'setup-incomplete' }
  | { kind: 'version-mismatch'; supported: readonly string[]; reported: string }
  | { kind: 'sign-in'; versionNotice: boolean }
  | { kind: 'enroll'; session: SessionAnswer; versionNotice: boolean }
  | { kind: 'ready'; session: SessionAnswer; navigation: Navigation; versionNotice: boolean };

export type BootDeps = {
  /** The API versions this admin build speaks. */
  supported: readonly string[];
  loadConfig: () => Promise<AdminConfig | null>;
  probe: (signal: AbortSignal) => Promise<unknown>;
  hasToken: () => boolean;
  session: (signal: AbortSignal) => Promise<SessionAnswer>;
  navigation: (signal: AbortSignal) => Promise<Navigation>;
  /** Called when the server rejects the restored token (401). */
  clearToken: () => void;
  timeoutMs?: number;
};

const PROBE_KEYS = ['api_version', 'origin_allowed', 'product', 'setup_complete', 'supported_versions'];

export function readProbe(value: unknown): Probe | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== PROBE_KEYS.length || keys.some((key, i) => key !== PROBE_KEYS[i])) return null;
  const p = value as Record<string, unknown>;
  if (p.product !== brand.slug || typeof p.api_version !== 'string') return null;
  if (!Array.isArray(p.supported_versions) || !p.supported_versions.every((v) => typeof v === 'string')) return null;
  if (typeof p.origin_allowed !== 'boolean' || typeof p.setup_complete !== 'boolean') return null;
  return p as unknown as Probe;
}

/** Runs `step` with its own abort signal; a step that outlives the limit is aborted and counts as a failure. */
async function bounded<T>(step: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), ms);
  try {
    return await step(control.signal);
  } finally {
    clearTimeout(timer);
  }
}

const isUnauthorized = (error: unknown) => (error as { status?: number } | null)?.status === 401;

export async function boot(deps: BootDeps): Promise<BootResult> {
  const ms = deps.timeoutMs ?? 5000;
  const config = await deps.loadConfig().catch(() => null);
  if (config === null) return { kind: 'config-missing' };

  // The probe gets one retry: a single dropped request must not show an error screen.
  let raw: unknown;
  try {
    raw = await bounded(deps.probe, ms).catch(() => bounded(deps.probe, ms));
  } catch {
    return { kind: 'unreachable', during: 'probe' };
  }
  const probe = readProbe(raw);
  if (probe === null) return { kind: 'wrong-server' }; // nothing is sent to a server that does not answer the fixed shape
  // A same-origin GET carries no Origin header, so the server cannot say yes; only a cross-origin admin checks the flag.
  if (!config.sameOrigin && !probe.origin_allowed) return { kind: 'origin-not-allowed' };
  if (!probe.setup_complete) return { kind: 'setup-incomplete' };
  const speaks = deps.supported.filter((v) => probe.supported_versions.includes(v));
  if (speaks.length === 0) return { kind: 'version-mismatch', supported: deps.supported, reported: probe.api_version };
  const versionNotice = !speaks.includes(probe.api_version);

  if (!deps.hasToken()) return { kind: 'sign-in', versionNotice };
  let session: SessionAnswer;
  try {
    session = await bounded(deps.session, ms);
  } catch (error) {
    if (isUnauthorized(error)) {
      deps.clearToken();
      return { kind: 'sign-in', versionNotice };
    }
    return { kind: 'unreachable', during: 'session' };
  }
  if (session.mfa.limited) return { kind: 'enroll', session, versionNotice };
  try {
    return { kind: 'ready', session, navigation: await bounded(deps.navigation, ms), versionNotice };
  } catch (error) {
    if (isUnauthorized(error)) {
      deps.clearToken();
      return { kind: 'sign-in', versionNotice };
    }
    return { kind: 'unreachable', during: 'navigation' };
  }
}
