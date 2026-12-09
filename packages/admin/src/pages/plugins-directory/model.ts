import { reviewPath, trustLabelKey } from '../plugins/model.ts';

export type RegistryState = {
  status: 'never' | 'ok' | 'refused' | 'unreachable';
  reason: string | null;
  index_version: number | null;
  fetched_at: string | null;
  expires_at: string | null;
};

export type Notice =
  | { kind: 'ok' }
  | { kind: 'checking' }
  | { kind: 'unreachable' }
  | { kind: 'no_root_key' }
  | { kind: 'unverifiable'; reasonKey: 'unsigned' | 'expired' | 'older' | 'other'; expiresAt: string | null };

export type PaymentOrigins = {
  script: readonly string[];
  frame: readonly string[];
  connect: readonly string[];
};

export type DirectoryEntry = {
  name: string;
  version: string;
  summary: string | null;
  type: string;
  license: string | null;
  reviewed: boolean;
  registry_id: string;
  registry_kind: string;
  capabilities: readonly string[];
  network_domains: readonly string[];
  payment_origins: PaymentOrigins;
  compat: { ok: boolean; reason?: string; detail?: string };
  installed: { version: string } | null;
};

export type DirectoryRow = {
  key: string;
  name: string;
  version: string;
  display_name: string;
  display_summary: string;
  license: string;
  trust: 'reviewed' | 'unreviewed';
  trustLabelKey: string;
  compat: { kind: 'compatible' | 'incompatible'; reason: string | null };
  installedVersion: string | null;
  registry_id: string;
  registry_kind: string;
  registryLabel: string | null;
  installPath: string;
  type: string;
  entry: DirectoryEntry;
};

export type DirectoryFilters = {
  search: string;
  type: string | 'all';
  trust: 'all' | 'reviewed' | 'unreviewed';
  compat: 'all' | 'compatible';
  registryId: string | 'all';
};

const NAME_MAX = 200;
const SUMMARY_MAX = 280;
const LICENSE_MAX = 64;

export function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  return value.slice(0, max);
}

export function rowKey(entry: Pick<DirectoryEntry, 'registry_id' | 'name' | 'version'>): string {
  return `${entry.registry_id}::${entry.name}::${entry.version}`;
}

export function compatBadge(entry: Pick<DirectoryEntry, 'compat'>): {
  kind: 'compatible' | 'incompatible';
  reason: string | null;
} {
  if (entry.compat?.ok === true) return { kind: 'compatible', reason: null };
  const reason = typeof entry.compat?.reason === 'string' ? entry.compat.reason : null;
  return { kind: 'incompatible', reason };
}

export function noticeOf(state: RegistryState): Notice {
  if (state.status === 'ok') return { kind: 'ok' };
  if (state.status === 'never') return { kind: 'checking' };
  if (state.status === 'unreachable') return { kind: 'unreachable' };
  if (state.reason === 'no_root_key') return { kind: 'no_root_key' };
  const reasonKey =
    state.reason === 'unsigned' || state.reason === 'bad_format'
      ? 'unsigned'
      : state.reason === 'index_expired'
        ? 'expired'
        : state.reason === 'index_older'
          ? 'older'
          : 'other';
  return { kind: 'unverifiable', reasonKey, expiresAt: state.expires_at };
}

export function clearedFilters(): DirectoryFilters {
  return { search: '', type: 'all', trust: 'all', compat: 'all', registryId: 'all' };
}

export function filterEntries(entries: readonly DirectoryEntry[], filters: DirectoryFilters): DirectoryEntry[] {
  const needle = filters.search.trim().toLowerCase();
  return entries.filter((item) => {
    if (needle) {
      const hay = `${item.name ?? ''} ${item.summary ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    if (filters.type !== 'all' && item.type !== filters.type) return false;
    if (filters.trust === 'reviewed' && item.reviewed !== true) return false;
    if (filters.trust === 'unreviewed' && item.reviewed === true) return false;
    if (filters.compat === 'compatible' && item.compat?.ok !== true) return false;
    if (filters.registryId !== 'all' && item.registry_id !== filters.registryId) return false;
    return true;
  });
}

export function rowsFrom(
  entries: readonly DirectoryEntry[],
  opts: { registryCount: number; registryNames?: Readonly<Record<string, string>> },
): DirectoryRow[] {
  const showRegistry = opts.registryCount > 1;
  return entries.map((item) => {
    const trust = item.reviewed === true ? 'reviewed' : 'unreviewed';
    const name = cut(String(item.name ?? ''), NAME_MAX);
    const summary = cut(String(item.summary ?? ''), SUMMARY_MAX);
    const license = cut(String(item.license ?? ''), LICENSE_MAX);
    const registryName = opts.registryNames?.[item.registry_id] ?? item.registry_id;
    return {
      key: rowKey(item),
      name: item.name,
      version: item.version,
      display_name: name,
      display_summary: summary,
      license,
      trust,
      trustLabelKey: trustLabelKey(trust),
      compat: compatBadge(item),
      installedVersion: item.installed?.version ?? null,
      registry_id: item.registry_id,
      registry_kind: item.registry_kind,
      registryLabel: showRegistry ? registryName : null,
      installPath: reviewPath({
        name: item.name,
        version: item.version,
        registryId: item.registry_id,
        mode: 'install',
      }),
      type: item.type,
      entry: item,
    };
  });
}

export function registryNoticeKeys(notice: Notice): {
  titleKey: string;
  bodyKey?: string;
  reasonKey?: string;
} {
  switch (notice.kind) {
    case 'ok':
      return { titleKey: 'ui.pluginsDirectory.notice.ok' };
    case 'checking':
      return { titleKey: 'ui.pluginsDirectory.notice.checking' };
    case 'unreachable':
      return { titleKey: 'ui.pluginsDirectory.notice.unreachable' };
    case 'no_root_key':
      return { titleKey: 'plugins.this_runtime_has_no_registry_root_key_so_it_cann' };
    case 'unverifiable':
      return {
        titleKey: 'plugins.pl_12_title',
        bodyKey: 'plugins.pl_12_closing_line',
        reasonKey:
          notice.reasonKey === 'unsigned'
            ? 'plugins.pl_12_reasons'
            : notice.reasonKey === 'expired'
              ? 'ui.pluginsDirectory.reason.expired'
              : notice.reasonKey === 'older'
                ? 'ui.pluginsDirectory.reason.older'
                : 'ui.pluginsDirectory.reason.other',
      };
  }
}

export function typesIn(entries: readonly DirectoryEntry[]): string[] {
  const seen = new Set<string>();
  for (const item of entries) {
    if (typeof item.type === 'string' && item.type !== '') seen.add(item.type);
  }
  return [...seen].sort();
}

export function failedRegistryIds(registries: readonly { id: string; state: RegistryState }[]): string[] {
  return registries
    .filter((item) => {
      const notice = noticeOf(item.state);
      return notice.kind !== 'ok' && notice.kind !== 'checking';
    })
    .map((item) => item.id);
}

export function isPartial(registries: readonly { id: string; state: RegistryState }[]): {
  partial: boolean;
  ok: number;
  failed: number;
} {
  let ok = 0;
  let failed = 0;
  for (const item of registries) {
    const notice = noticeOf(item.state);
    if (notice.kind === 'ok') ok += 1;
    else if (notice.kind !== 'checking') failed += 1;
  }
  return { partial: ok > 0 && failed > 0, ok, failed };
}
