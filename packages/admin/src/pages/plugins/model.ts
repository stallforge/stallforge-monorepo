import { sortByRisk } from './capabilities.ts';

export type Status =
  | 'revoked_critical'
  | 'revoked'
  | 'incompatible'
  | 'update_available'
  | 'restart_pending'
  | 'disabled'
  | 'enabled';

export type Trust = 'official' | 'reviewed' | 'unreviewed';

export type PluginAction = 'configure' | 'update' | 'enable' | 'disable' | 'detach' | 'attach' | 'delete_data';

export type UpgradeHint = {
  version: string;
  registry_id: string;
  reviewed?: boolean;
  compat?: { ok: boolean };
} | null;

export type RevokedInfo = {
  critical: boolean;
  reason: string | null;
  at: string;
} | null;

export type NoticeInfo = {
  id: string;
  kind: string;
  severity: string;
  plugin: string;
  version: string;
  code: string;
  message: string;
  created_at: string;
};

export type PaymentOrigins = {
  script: readonly string[];
  frame: readonly string[];
  connect: readonly string[];
};

export type Row = {
  name: string;
  version: string;
  trust: Trust;
  enabled: boolean;
  state: string | null;
  required: boolean;
  official: boolean;
  detached: boolean;
  registry_id: string | null;
  source_kind: string | null;
  reviewed: boolean;
  sdk_ok: boolean;
  reason: string | null;
  restart_pending: boolean;
  revoked: RevokedInfo;
  upgrade: UpgradeHint;
  dependents: readonly string[];
  capabilities: readonly string[];
  permission_count: number;
  has_settings: boolean;
  license: string | null;
  summary: string | null;
  network_domains: readonly string[];
  payment_origins: PaymentOrigins;
  dependencies: readonly { name: string; range?: string; state?: string }[];
  installed_at: string | null;
  installed_by: string | null;
  repository: string | null;
  notices: readonly NoticeInfo[];
  /** Display-truncated fields (model cuts hostile or over-long registry text). */
  display_name: string;
  display_summary: string | null;
};

export type PluginListItem = {
  name: string;
  version?: string | null;
  trust?: string;
  state?: string | null;
  enabled?: boolean;
  required?: boolean;
  reason?: string | null;
  sdk_ok?: boolean;
  capabilities?: readonly string[];
  has_settings?: boolean;
  type?: string | null;
};

export type InstallItem = {
  name: string;
  version: string;
  source_kind?: string | null;
  registry_id?: string | null;
  reviewed?: boolean;
  trust?: string;
  state?: string | null;
  enabled?: boolean;
  detached?: boolean;
  runs_as?: string;
  revoked?: RevokedInfo;
  sdk_ok?: boolean;
  reason?: string | null;
  dependents?: readonly string[];
  upgrade?: UpgradeHint;
  capabilities?: readonly string[];
  license?: string | null;
  summary?: string | null;
  network_domains?: readonly string[];
  payment_origins?: PaymentOrigins | null;
  dependencies?: readonly { name: string; range?: string; state?: string }[];
  installed_at?: string | null;
  installed_by?: string | null;
  repository?: string | null;
  has_settings?: boolean;
  required?: boolean;
  restart_pending?: boolean;
};

export type Filters = {
  search: string;
  status: Status | 'all';
  trust: Trust | 'all';
};

export const UPLOAD_REVIEW_PATH = '/platform/plugins/review/upload';

const NAME_MAX = 100;
const SUMMARY_MAX = 90;
const REASON_MAX = 300;

export function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  return value.slice(0, max);
}

export function statusOf(
  row: Pick<Row, 'revoked' | 'reason' | 'sdk_ok' | 'restart_pending' | 'enabled' | 'state' | 'upgrade'>,
): Status {
  if (row.revoked?.critical) return 'revoked_critical';
  if (row.revoked) return 'revoked';
  if (row.reason === 'sdk_range' || row.sdk_ok === false) return 'incompatible';
  if (row.restart_pending) return 'restart_pending';
  if (!row.enabled || row.state !== 'active') return 'disabled';
  if (row.upgrade !== null) return 'update_available';
  return 'enabled';
}

function asTrust(value: string | undefined, fallback: Trust): Trust {
  if (value === 'official' || value === 'reviewed' || value === 'unreviewed') return value;
  return fallback;
}

function emptyOrigins(): PaymentOrigins {
  return { script: [], frame: [], connect: [] };
}

function buildRow(
  partial: Omit<Row, 'display_name' | 'display_summary' | 'permission_count'> & {
    permission_count?: number;
  },
): Row {
  const capabilities = sortByRisk(partial.capabilities);
  return {
    ...partial,
    capabilities,
    permission_count: partial.permission_count ?? capabilities.length,
    display_name: cut(partial.name, NAME_MAX),
    display_summary: partial.summary === null ? null : cut(partial.summary, SUMMARY_MAX),
  };
}

/**
 * Join loader plugins with registry installs and notices.
 * A plugin missing from installs is treated as official (no detach).
 */
export function rowsFrom(
  plugins: readonly PluginListItem[],
  installs: readonly InstallItem[],
  notices: readonly NoticeInfo[] = [],
): Row[] {
  const byName = new Map<string, PluginListItem>();
  for (const plugin of plugins) byName.set(plugin.name, plugin);

  const installByName = new Map<string, InstallItem>();
  for (const install of installs) {
    if (install.detached) continue;
    installByName.set(install.name, install);
  }

  const noticesByPlugin = new Map<string, NoticeInfo[]>();
  for (const notice of notices) {
    const list = noticesByPlugin.get(notice.plugin) ?? [];
    list.push(notice);
    noticesByPlugin.set(notice.plugin, list);
  }

  const names = new Set<string>([...byName.keys(), ...installByName.keys()]);
  const rows: Row[] = [];

  for (const name of names) {
    const plugin = byName.get(name);
    const install = installByName.get(name);
    const official = install === undefined;
    const trust = official
      ? asTrust(plugin?.trust, 'official')
      : asTrust(install.trust ?? (install.reviewed ? 'reviewed' : 'unreviewed'), 'reviewed');
    const capabilities = [...(install?.capabilities ?? plugin?.capabilities ?? [])];
    const enabled = install?.enabled ?? plugin?.enabled ?? false;
    const state = install?.state ?? plugin?.state ?? null;
    const reasonRaw = install?.reason ?? plugin?.reason ?? null;
    const reason = reasonRaw === null ? null : cut(reasonRaw, REASON_MAX);

    rows.push(
      buildRow({
        name,
        version: install?.version ?? plugin?.version ?? '',
        trust: official ? 'official' : trust,
        enabled,
        state,
        required: install?.required === true || plugin?.required === true,
        official,
        detached: false,
        registry_id: install?.registry_id ?? null,
        source_kind: install?.source_kind ?? null,
        reviewed: install?.reviewed ?? trust !== 'unreviewed',
        sdk_ok: install?.sdk_ok !== false && plugin?.sdk_ok !== false,
        reason,
        restart_pending: install?.restart_pending === true,
        revoked: install?.revoked ?? null,
        upgrade: install?.upgrade ?? null,
        dependents: install?.dependents ?? [],
        capabilities,
        has_settings: install?.has_settings === true || plugin?.has_settings === true,
        license: install?.license ?? null,
        summary: install?.summary ?? null,
        network_domains: install?.network_domains ?? [],
        payment_origins: install?.payment_origins ?? emptyOrigins(),
        dependencies: install?.dependencies ?? [],
        installed_at: install?.installed_at ?? null,
        installed_by: install?.installed_by ?? null,
        repository: install?.repository ?? null,
        notices: noticesByPlugin.get(name) ?? [],
      }),
    );
  }

  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}

/** Detached install rows for the section under the main table. */
export function detachedFrom(installs: readonly InstallItem[]): Row[] {
  return installs
    .filter((item) => item.detached === true)
    .map((install) =>
      buildRow({
        name: install.name,
        version: install.version,
        trust: asTrust(install.trust ?? (install.reviewed ? 'reviewed' : 'unreviewed'), 'reviewed'),
        enabled: false,
        state: 'detached',
        required: false,
        official: false,
        detached: true,
        registry_id: install.registry_id ?? null,
        source_kind: install.source_kind ?? null,
        reviewed: install.reviewed ?? false,
        sdk_ok: install.sdk_ok !== false,
        reason: install.reason ?? null,
        restart_pending: false,
        revoked: install.revoked ?? null,
        upgrade: null,
        dependents: install.dependents ?? [],
        capabilities: [...(install.capabilities ?? [])],
        has_settings: install.has_settings === true,
        license: install.license ?? null,
        summary: install.summary ?? null,
        network_domains: install.network_domains ?? [],
        payment_origins: install.payment_origins ?? emptyOrigins(),
        dependencies: install.dependencies ?? [],
        installed_at: install.installed_at ?? null,
        installed_by: install.installed_by ?? null,
        repository: install.repository ?? null,
        notices: [],
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function filterRows(rows: readonly Row[], filters: Filters): Row[] {
  const search = filters.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (search && !row.name.toLowerCase().includes(search) && !(row.summary ?? '').toLowerCase().includes(search)) {
      return false;
    }
    if (filters.status !== 'all' && statusOf(row) !== filters.status) return false;
    if (filters.trust !== 'all' && row.trust !== filters.trust) return false;
    return true;
  });
}

/** Plugins that depend on `name` (from each row's server-provided dependents list). */
export function dependentsOf(rows: readonly Row[], name: string): string[] {
  const row = rows.find((item) => item.name === name);
  if (row) return [...row.dependents];
  return rows.filter((item) => item.dependents.includes(name) && !item.detached).map((item) => item.name);
}

export function reviewPath(input: {
  name: string;
  version: string;
  registryId: string;
  mode: 'install' | 'upgrade';
}): string {
  const name = encodeURIComponent(input.name);
  const version = encodeURIComponent(input.version);
  const registry = encodeURIComponent(input.registryId);
  return `/platform/plugins/review/${name}/${version}?registry=${registry}&mode=${input.mode}`;
}

const INSTALL_PERM = 'plugin:install';

/**
 * Actions visible for a row given the signed-in member's permissions.
 * Delete data is never offered on the main table (only the detached list).
 */
export function actionsFor(
  row: Row,
  permissions: ReadonlySet<string> | readonly string[],
  opts: { detachedList?: boolean } = {},
): PluginAction[] {
  const can = (perm: string) =>
    permissions instanceof Set ? permissions.has(perm) : (permissions as readonly string[]).includes(perm);
  const install = can(INSTALL_PERM);
  const out: PluginAction[] = [];

  if (opts.detachedList) {
    if (install) {
      out.push('attach');
      out.push('delete_data');
    }
    return out;
  }

  if (row.has_settings) out.push('configure');
  if (!install) return out;

  if (row.upgrade) out.push('update');
  if (row.required) {
    // Required plugins cannot be disabled from the menu.
  } else if (row.enabled && row.state === 'active') {
    out.push('disable');
  } else {
    out.push('enable');
  }
  if (!row.official) out.push('detach');
  return out;
}

/** Exact match (case and spaces matter) for delete-data type-to-confirm. */
export function nameMatchesConfirm(typed: string, name: string): boolean {
  return typed === name;
}

export type SafeLink = { kind: 'link'; href: string; host: string } | { kind: 'text'; value: string };

/** Only https links open; javascript/data and other schemes render as plain text. */
export function safeLink(value: string | null | undefined): SafeLink | null {
  if (value === null || value === undefined) return null;
  const trimmed = cut(String(value).trim(), 2000);
  if (trimmed === '') return null;
  if (!trimmed.toLowerCase().startsWith('https://')) {
    return { kind: 'text', value: trimmed };
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:') return { kind: 'text', value: trimmed };
    return { kind: 'link', href: url.toString(), host: url.host };
  } catch {
    return { kind: 'text', value: trimmed };
  }
}

export function statusLabelKey(status: Status): string {
  switch (status) {
    case 'revoked_critical':
      return 'ui.plugins.status.revoked_critical';
    case 'revoked':
      return 'ui.plugins.status.revoked';
    case 'incompatible':
      return 'ui.plugins.status.incompatible';
    case 'update_available':
      return 'ui.plugins.status.update_available';
    case 'restart_pending':
      return 'ui.plugins.status.restart_pending';
    case 'disabled':
      return 'ui.plugins.status.disabled';
    case 'enabled':
      return 'ui.plugins.status.enabled';
  }
}

export function trustLabelKey(trust: Trust): string {
  switch (trust) {
    case 'official':
      return 'plugins.pl_01_text';
    case 'reviewed':
      return 'plugins.pl_01_text_3';
    case 'unreviewed':
      return 'plugins.pl_01_text_5';
  }
}

export function trustMeaningKey(trust: Trust): string {
  switch (trust) {
    case 'official':
      return 'plugins.pl_01_text_2';
    case 'reviewed':
      return 'plugins.pl_01_text_4';
    case 'unreviewed':
      return 'plugins.pl_01_text_6';
  }
}

export function errorKey(code: string, reason?: string | null): string {
  if (reason) return `ui.plugins.error.${reason}`;
  return `ui.plugins.error.${code}`;
}

export function statusTone(status: Status): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'enabled':
      return 'success';
    case 'update_available':
      return 'accent';
    case 'restart_pending':
    case 'incompatible':
    case 'disabled':
      return 'warning';
    case 'revoked':
    case 'revoked_critical':
      return 'danger';
  }
}
