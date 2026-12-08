// Declared settings the admin API can write: core entries plus each loaded plugin's manifest list.
import { checkAccent } from '#contracts/src/admin/contrast.mjs';
import { OutboundProxyError, parseProxyAddress } from '../net/outbound-proxy.mjs';
import { assertTimeZone } from '../tenancy/default-scope.mjs';
import { BrandingInvalid, validateAccent, validateLogoUrl, validateProductName } from './branding-rules.mjs';
import { SettingsError } from './settings.mjs';

const asSettingsError = (fn) => (value) => {
  try {
    fn(value);
  } catch (error) {
    if (error instanceof BrandingInvalid) throw new SettingsError('settings_invalid', error.message);
    throw error;
  }
};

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
    key: 'network.outbound_proxy',
    type: 'string',
    label: 'Outbound proxy address',
    label_key: 'core.settings.network.outbound_proxy.label',
    form: true,
    scope: 'platform',
    check: (value) => {
      try {
        parseProxyAddress(value);
      } catch (error) {
        if (error instanceof OutboundProxyError) {
          throw new SettingsError('settings_invalid', error.message);
        }
        throw error;
      }
    },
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
  {
    key: 'branding.product_name',
    type: 'string',
    label: 'Admin product name',
    form: false,
    scope: 'platform',
    check: asSettingsError(validateProductName),
  },
  {
    key: 'branding.accent',
    type: 'string',
    label: 'Admin accent color',
    form: false,
    scope: 'platform',
    check: asSettingsError((value) => {
      const accent = validateAccent(value);
      if (!checkAccent(accent).ok)
        throw new BrandingInvalid('accent', 'The accent does not meet the contrast minimum.');
    }),
  },
  {
    key: 'branding.logo_url',
    type: 'string',
    label: 'Admin logo address',
    form: false,
    scope: 'platform',
    check: asSettingsError((value) => (value === '' ? '' : validateLogoUrl(value))),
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
