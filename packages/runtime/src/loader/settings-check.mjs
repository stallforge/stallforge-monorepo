// Validates the settings a manifest declares against what is stored. A value comes from the store, then from the declared
// default. The manifest `env` field is never read: a manifest must not be able to name a process variable.
const JSON_SETTING_MAX_BYTES = 8192;

function valueProblem(declaration, value) {
  if (declaration.type === 'string') return typeof value === 'string' ? null : 'must be a string';
  if (declaration.type === 'number')
    return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
  if (declaration.type === 'boolean') return typeof value === 'boolean' ? null : 'must be true or false';
  if (declaration.type === 'enum')
    return (declaration.values ?? []).includes(value)
      ? null
      : `must be one of ${(declaration.values ?? []).join(', ')}`;
  if (declaration.type === 'json') {
    let encoded;
    try {
      encoded = JSON.stringify(value);
    } catch {
      return 'must be serialisable JSON';
    }
    if (encoded === undefined) return 'must be serialisable JSON';
    if (Buffer.byteLength(encoded) > JSON_SETTING_MAX_BYTES) {
      return `must be at most ${JSON_SETTING_MAX_BYTES} bytes after JSON.stringify`;
    }
    return null;
  }
  return 'has an unknown type';
}

export async function checkSettings({ manifest, store, settings, vault, pluginDir = null }) {
  const missing = [];
  const invalid = [];
  const values = {};
  for (const declaration of manifest.settings ?? []) {
    if (declaration.type === 'secret') {
      const secret = await vault.get(store, { owner: manifest.name, name: declaration.key });
      if (secret === null && declaration.required === true) missing.push(declaration.key);
      continue;
    }
    const stored = await settings.get(store, { owner: manifest.name, key: declaration.key });
    const value = stored !== undefined ? stored : declaration.default;
    if (value === undefined) {
      if (declaration.required === true) missing.push(declaration.key);
      continue;
    }
    const problem = valueProblem(declaration, value);
    if (problem !== null) invalid.push({ key: declaration.key, rule: problem });
    else values[declaration.key] = value;
  }

  if (manifest.settings_schema && pluginDir) {
    const { compileForm, loadGroup } = await import('../admin-api/settings/form.mjs');
    const group = loadGroup({ owner: manifest.name, manifest, pluginDir });
    if (group.error) {
      invalid.push({ key: 'settings_schema', rule: group.error });
    } else {
      const compiled = compileForm(group);
      if (!compiled.ok) invalid.push({ key: 'settings_schema', rule: compiled.error });
    }
  }

  return { ok: missing.length === 0 && invalid.length === 0, values, missing, invalid };
}
