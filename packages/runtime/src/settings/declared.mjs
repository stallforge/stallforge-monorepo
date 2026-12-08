// Declared settings the admin API can write: core entries plus each loaded plugin's manifest list.
import { assertTimeZone } from '../tenancy/default-scope.mjs';
import { SettingsError } from './settings.mjs';

export const CORE_SETTINGS = Object.freeze([
  {
    key: 'store.time_zone',
    type: 'string',
    label: 'Store time zone',
    label_key: 'core.settings.store.time_zone.label',
    form: true,
    check: assertTimeZone,
  },
  {
    key: 'admin.disabled_contributions',
    type: 'string',
    label: 'Disabled admin contributions',
    default: '',
    scope: 'platform',
  },
  // Written only by PUT /api/security/ip-allowlist, which refuses a list that would lock the saver out.
  {
    key: 'security.admin_ip_allowlist',
    type: 'string',
    label: 'Admin IP allow-list',
    default: '',
    scope: 'platform',
    managed_by: 'security',
  },
]);

export function declaredFor(owner, manifest, key) {
  if (owner === 'core') {
    const found = CORE_SETTINGS.find((item) => item.key === key) ?? null;
    return found?.managed_by === undefined ? found : null;
  }
  return (manifest?.settings ?? []).find((item) => item.key === key) ?? null;
}

const JSON_SETTING_MAX_BYTES = 8192;

function assertJsonSetting(value) {
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new SettingsError('settings_invalid', 'a json setting must be serialisable');
  }
  if (encoded === undefined) throw new SettingsError('settings_invalid', 'a json setting must be serialisable');
  if (Buffer.byteLength(encoded) > JSON_SETTING_MAX_BYTES) {
    throw new SettingsError(
      'settings_invalid',
      `a json setting must be at most ${JSON_SETTING_MAX_BYTES} bytes after JSON.stringify`,
    );
  }
  return value;
}

export function checkValue(declared, value) {
  if (declared.type === 'secret') {
    if (typeof value !== 'string' || value === '')
      throw new SettingsError('settings_invalid', 'a secret must be a non-empty string');
    return value;
  }
  if (declared.type === 'json') {
    assertJsonSetting(value);
    if (typeof declared.check === 'function') declared.check(value);
    return value;
  }
  const ok =
    declared.type === 'enum'
      ? declared.values.includes(value)
      : typeof value === declared.type && (declared.type !== 'number' || Number.isFinite(value));
  if (!ok) throw new SettingsError('settings_invalid', `the value does not match the setting type ${declared.type}`);
  if (typeof declared.check === 'function') declared.check(value);
  return value;
}
