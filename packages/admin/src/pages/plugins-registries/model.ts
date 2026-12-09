export type RegistryKind = 'official' | 'added' | string;

export type RegistryState = {
  status: 'never' | 'ok' | 'refused' | 'unreachable';
  reason: string | null;
  index_version: number | null;
  fetched_at: string | null;
  expires_at: string | null;
};

export type RegistryRow = {
  id: string;
  kind: RegistryKind;
  name: string;
  url: string;
  enabled: boolean;
  root_fingerprint: string | null;
  state: RegistryState;
};

export type RegistryAction = 'refresh' | 'enable' | 'disable' | 'change_address' | 'remove';

const INSTALL_PERM = 'plugin:install';

export function fingerprintGroups(hex: string): string[] {
  const clean = String(hex ?? '')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return [];
  const groups: string[] = [];
  for (let i = 0; i < 64; i += 4) groups.push(clean.slice(i, i + 4));
  return groups;
}

export function fingerprintMatches(typed: string, shown: string): boolean {
  const clean = (value: string) => value.replace(/\s+/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(clean(shown)) && clean(typed) === clean(shown);
}

export function isRegistryAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      value.endsWith('/')
    );
  } catch {
    return false;
  }
}

export function canAdd(input: {
  name: string;
  url: string;
  rootKeyId: string;
  rootPublicKey: string;
  typedFingerprint: string;
  shownFingerprint: string | null;
}): boolean {
  if (input.name.trim() === '') return false;
  if (!isRegistryAddress(input.url.trim())) return false;
  if (input.rootKeyId.trim() === '') return false;
  if (input.rootPublicKey.replace(/\s+/g, '') === '') return false;
  if (input.shownFingerprint === null) return false;
  return fingerprintMatches(input.typedFingerprint, input.shownFingerprint);
}

export function actionsFor(
  registry: Pick<RegistryRow, 'kind' | 'enabled'>,
  permissions: ReadonlySet<string> | readonly string[],
): RegistryAction[] {
  const can = (perm: string) =>
    permissions instanceof Set ? permissions.has(perm) : (permissions as readonly string[]).includes(perm);
  if (!can(INSTALL_PERM)) return [];
  const actions: RegistryAction[] = ['refresh', registry.enabled ? 'disable' : 'enable', 'change_address'];
  if (registry.kind !== 'official') actions.push('remove');
  return actions;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function stateLabelKey(state: RegistryState): string {
  if (state.status === 'ok') return 'ui.pluginsRegistries.state.ok';
  if (state.status === 'unreachable') return 'ui.pluginsRegistries.state.unreachable';
  if (state.status === 'never') return 'ui.pluginsRegistries.state.never';
  if (state.reason === 'no_root_key') return 'ui.pluginsRegistries.state.no_root_key';
  return 'ui.pluginsRegistries.state.refused';
}

export function stripKeyWhitespace(value: string): string {
  return value.replace(/\s+/g, '');
}
