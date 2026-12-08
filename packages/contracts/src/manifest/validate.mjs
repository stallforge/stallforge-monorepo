// Manifest validation with readable errors. Pure: no plugin code is read or run.
import fs from 'node:fs';
import path from 'node:path';
import AjvModule from 'ajv/dist/2020.js';

const Ajv2020 = AjvModule.default ?? AjvModule;
const readJson = (relative) => JSON.parse(fs.readFileSync(new URL(relative, import.meta.url), 'utf8'));

export const MANIFEST_SCHEMA = readJson('../../schemas/plugin-manifest.schema.json');
export const SLOTS = readJson('../../slots.json');
export const EXTENSION_POINTS = readJson('../../extension-points.json');
// Migration timeouts a manifest may set; the host applies the default when the manifest does not.
export const MIGRATION_TIMEOUTS = Object.freeze({
  lock: Object.freeze({ default: 5000, min: 100, max: 30000 }),
  statement: Object.freeze({ default: 30000, min: 1000, max: 120000 }),
});
// Columns the host adds to every plugin table. A plugin never declares them and never passes a scope.
export const HOST_COLUMNS = Object.freeze(['id', 'tenant_id', 'store_id', 'version', 'created_at', 'updated_at']);
export const SETTINGS_SCHEMA_MAX_BYTES = 65536;
export const JSON_SETTING_DEFAULT_MAX_BYTES = 8192;

const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
const validateSchema = ajv.compile(MANIFEST_SCHEMA);
const slotByName = new Map(SLOTS.slots.map((slot) => [slot.name, slot]));
const extensionPointById = new Map(EXTENSION_POINTS.points.map((point) => [point.id, point]));

const FIELD_KIND = Object.freeze({ screens: 'screen', admin: 'module' });

function describe(error) {
  const where = error.instancePath === '' ? '(manifest)' : error.instancePath;
  const p = error.params ?? {};
  let text;
  switch (error.keyword) {
    case 'required':
      text = `missing required field "${p.missingProperty}"`;
      break;
    case 'additionalProperties':
      text = `unknown field "${p.additionalProperty}" is not allowed`;
      break;
    case 'enum':
      text = `must be one of ${p.allowedValues.join(', ')}`;
      break;
    case 'const':
      text = `must be ${JSON.stringify(p.allowedValue)}`;
      break;
    case 'pattern':
      text = `does not match the required format ${p.pattern}`;
      break;
    case 'type':
      text = `must be of type ${Array.isArray(p.type) ? p.type.join(' or ') : p.type}`;
      break;
    case 'uniqueItems':
      text = `items must be unique (items ${p.j} and ${p.i} are equal)`;
      break;
    case 'contains':
      text = 'must include "network:fetch" when a network section is declared';
      break;
    case 'false schema':
      text = 'is not allowed for this setting type';
      break;
    case 'oneOf':
      text = 'must declare exactly one of cron or every_ms';
      break;
    case 'propertyNames':
      text = `property name "${p.propertyName}" does not follow the naming rule`;
      break;
    default:
      text = error.message;
  }
  return { path: error.instancePath, rule: error.keyword, message: `${where}: ${text}` };
}

function crossChecks(m) {
  const out = [];
  const add = (path, rule, text) => out.push({ path, rule, message: `${path}: ${text}` });
  const duplicates = (items, keyOf, path, label) => {
    const seen = new Map();
    items.forEach((item, index) => {
      const key = keyOf(item);
      if (seen.has(key))
        add(`${path}/${index}`, 'duplicate', `${label} "${key}" is already declared at ${path}/${seen.get(key)}`);
      else seen.set(key, index);
    });
  };

  (m.slots ?? []).forEach((claim, i) => {
    const entry = slotByName.get(claim.slot);
    if (!entry) {
      add(
        `/slots/${i}/slot`,
        'registry',
        `unknown slot "${claim.slot}"; known slots: ${[...slotByName.keys()].join(', ')}`,
      );
      return;
    }
    if (claim.mode !== entry.mode) {
      add(
        `/slots/${i}/mode`,
        'registry',
        `slot "${claim.slot}" has mode "${entry.mode}" in the registry but the manifest claims "${claim.mode}"`,
      );
    }
    if (claim.scope_value !== undefined && entry.scope === null) {
      add(`/slots/${i}/scope_value`, 'registry', `slot "${claim.slot}" has no scope, so scope_value is not allowed`);
    }
  });
  duplicates(m.slots ?? [], (c) => `${c.slot}:${c.scope_value ?? ''}`, '/slots', 'slot claim');

  (m.tables ?? []).forEach((table, t) => {
    const columns = new Set();
    const types = new Map();
    table.columns.forEach((column, c) => {
      if (HOST_COLUMNS.includes(column.name)) {
        add(
          `/tables/${t}/columns/${c}/name`,
          'reserved',
          `column name "${column.name}" is reserved because the host adds it`,
        );
      }
      if (columns.has(column.name))
        add(`/tables/${t}/columns/${c}/name`, 'duplicate', `column "${column.name}" is declared twice`);
      columns.add(column.name);
      types.set(column.name, column.type);
    });
    const known = (list, path) =>
      list.forEach((name, n) => {
        if (!columns.has(name))
          add(`${path}/${n}`, 'reference', `column "${name}" is not declared in table "${table.name}"`);
      });
    (table.unique ?? []).forEach((set, u) => {
      known(set, `/tables/${t}/unique/${u}`);
      set.forEach((name, n) => {
        if (types.get(name) === 'json')
          add(`/tables/${t}/unique/${u}/${n}`, 'index_type', `json column "${name}" cannot be part of a key`);
      });
    });
    (table.indexes ?? []).forEach((index, x) => {
      known(index.columns, `/tables/${t}/indexes/${x}/columns`);
      index.columns.forEach((name, n) => {
        if (types.get(name) === 'json')
          add(`/tables/${t}/indexes/${x}/columns/${n}`, 'index_type', `json column "${name}" cannot be indexed`);
      });
    });
  });
  duplicates(m.tables ?? [], (table) => table.name, '/tables', 'table');

  (m.settings ?? []).forEach((setting, i) => {
    if (setting.type === 'enum' && setting.default !== undefined && !setting.values.includes(setting.default)) {
      add(`/settings/${i}/default`, 'enum_default', `default "${setting.default}" is not one of the declared values`);
    }
    if (setting.type === 'json' && setting.default !== undefined) {
      const size = Buffer.byteLength(JSON.stringify(setting.default), 'utf8');
      if (size > JSON_SETTING_DEFAULT_MAX_BYTES) {
        add(
          `/settings/${i}/default`,
          'size',
          `json default is ${size} bytes; the limit is ${JSON_SETTING_DEFAULT_MAX_BYTES}`,
        );
      }
    }
  });
  duplicates(m.settings ?? [], (s) => s.key, '/settings', 'setting');
  duplicates(m.routes ?? [], (r) => `${r.method} ${r.path}`, '/routes', 'route');
  (m.routes ?? []).forEach((route, i) => {
    const at = `/routes/${i}`;
    if (route.policy === 'publishable') {
      if (route.public_fields === undefined)
        add(`${at}/public_fields`, 'required', 'is required when the policy is publishable');
      if (route.embed === true && route.method !== 'GET')
        add(`${at}/embed`, 'embed_method', 'embed is only allowed on a GET route');
      if (route.cache !== undefined) {
        if (route.method !== 'GET') add(`${at}/cache`, 'cache_method', 'cache is only allowed on a GET route');
        if (route.embed === true) add(`${at}/cache`, 'cache_embed', 'cache is not allowed on an embed route');
      }
      if (route.credentials === true && route.cache !== undefined)
        add(`${at}/credentials`, 'credentials_no_cache', 'credentials is not allowed on a cached route');
      return;
    }
    if (route.policy === 'customer') {
      if (route.public_fields === undefined)
        add(`${at}/public_fields`, 'required', 'is required when the policy is customer');
      if (route.embed !== undefined)
        add(`${at}/embed`, 'customer_no_embed', 'embed is not allowed when the policy is customer');
      if (route.cache !== undefined)
        add(`${at}/cache`, 'customer_no_cache', 'cache is not allowed when the policy is customer');
      return;
    }
    for (const field of ['public_fields', 'embed', 'rate_limit', 'cache', 'credentials']) {
      if (route[field] !== undefined)
        add(`${at}/${field}`, 'publishable_only', 'is only allowed when the policy is publishable');
    }
  });
  duplicates(m.jobs ?? [], (j) => j.id, '/jobs', 'job');
  duplicates(m.webhooks ?? [], (w) => w.name, '/webhooks', 'webhook');
  duplicates(m.screens ?? [], (s) => s.id, '/screens', 'screen');
  duplicates(m.admin ?? [], (a) => a.id, '/admin', 'admin module');
  duplicates(m.actions ?? [], (a) => a.id, '/actions', 'action');
  duplicates(m.services ?? [], (s) => s.name, '/services', 'service');
  duplicates(m.services ?? [], (s) => s.handler, '/services', 'service handler');

  for (const [field, kind] of Object.entries(FIELD_KIND)) {
    (m[field] ?? []).forEach((entry, i) => {
      const point = extensionPointById.get(entry.attach_to);
      const at = `/${field}/${i}/attach_to`;
      if (!point) {
        add(at, 'composition', `unknown attachment point "${entry.attach_to}"`);
        return;
      }
      if (!point.accepts.includes(kind)) {
        add(at, 'composition', `attachment point "${entry.attach_to}" does not accept ${kind} contributions`);
      }
    });
  }

  if (m.ui_schema !== undefined && m.settings_schema === undefined) {
    add('/ui_schema', 'composition', 'ui_schema requires settings_schema');
  }

  const integerHost = m.network?.integer_amount_host;
  if (integerHost !== undefined && !m.network.domains.includes(integerHost)) {
    add('/network/integer_amount_host', 'reference', `"${integerHost}" is not one of network.domains`);
  }

  if ((m.capabilities ?? []).includes('plugins:call') && (m.dependencies?.length ?? 0) === 0) {
    add('/capabilities', 'composition', 'plugins:call requires at least one entry in dependencies');
  }
  if ((m.capabilities ?? []).includes('network:fetch_dynamic') && !m.capabilities.includes('network:fetch')) {
    add('/capabilities', 'composition', 'network:fetch_dynamic requires network:fetch');
  }

  const needsCode = (m.routes?.length ?? 0) + (m.webhooks?.length ?? 0) + (m.jobs?.length ?? 0) > 0;
  if (needsCode && m.entry === undefined)
    add('/entry', 'required', 'is required when routes, webhooks or jobs name handlers');
  return out;
}

// Fills every optional field with its empty default. Does not change the input.
export function normalizeManifest(manifest) {
  return {
    ...structuredClone(manifest),
    required: manifest.required === true,
    lock_timeout_ms: manifest.lock_timeout_ms ?? MIGRATION_TIMEOUTS.lock.default,
    statement_timeout_ms: manifest.statement_timeout_ms ?? MIGRATION_TIMEOUTS.statement.default,
    features: manifest.features ? [...manifest.features] : [],
    slots: structuredClone(manifest.slots ?? []),
    dependencies: structuredClone(manifest.dependencies ?? []),
    services: structuredClone(manifest.services ?? []),
    settings: structuredClone(manifest.settings ?? []),
    policies: structuredClone(manifest.policies ?? []),
    tables: structuredClone(manifest.tables ?? []),
    routes: structuredClone(manifest.routes ?? []),
    screens: structuredClone(manifest.screens ?? []),
    admin: structuredClone(manifest.admin ?? []),
    actions: structuredClone(manifest.actions ?? []),
    events: { subscribes: [...(manifest.events?.subscribes ?? [])], emits: [...(manifest.events?.emits ?? [])] },
    states: structuredClone(manifest.states ?? {}),
    translations: structuredClone(manifest.translations ?? {}),
    webhooks: structuredClone(manifest.webhooks ?? []),
    jobs: structuredClone(manifest.jobs ?? []),
    network: {
      domains: [...(manifest.network?.domains ?? [])],
      ...(manifest.network?.integer_amount_host === undefined
        ? {}
        : { integer_amount_host: manifest.network.integer_amount_host }),
    },
    ...(manifest.settings_schema === undefined ? {} : { settings_schema: manifest.settings_schema }),
    ...(manifest.ui_schema === undefined ? {} : { ui_schema: manifest.ui_schema }),
    ...(manifest.payment_origins === undefined ? {} : { payment_origins: structuredClone(manifest.payment_origins) }),
  };
}

// Returns { ok, errors, details, manifest }. errors are strings that start with the field path.
export function validateManifest(input) {
  const schemaOk = validateSchema(input);
  const details = schemaOk
    ? crossChecks(input)
    : (validateSchema.errors ?? []).filter((error) => error.keyword !== 'if').map(describe);
  const ok = details.length === 0;
  return { ok, errors: details.map((item) => item.message), details, manifest: ok ? normalizeManifest(input) : null };
}

export function validateManifestText(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = `(manifest): not valid JSON (${error.message})`;
    return { ok: false, errors: [message], details: [{ path: '', rule: 'json', message }], manifest: null };
  }
  return validateManifest(parsed);
}

// Folder-aware check kept apart from validateManifest, which reads no plugin code or files. Returns error strings that
// start with the field path. An allow-list must be a regular file inside the plugin folder; a link that leaves the folder
// does not count.
export function checkPublicFieldFiles(manifest, pluginDir) {
  const problems = [];
  const base = fs.realpathSync(pluginDir);
  (manifest.routes ?? []).forEach((route, i) => {
    if ((route.policy !== 'publishable' && route.policy !== 'customer') || route.public_fields === undefined) return;
    const where = `/routes/${i}/public_fields`;
    try {
      const real = fs.realpathSync(path.join(base, route.public_fields));
      if (real !== base && !real.startsWith(base + path.sep)) {
        problems.push(`${where}: ${route.public_fields} leaves the plugin folder`);
      } else if (!fs.statSync(real).isFile()) {
        problems.push(`${where}: ${route.public_fields} is not a file`);
      }
    } catch {
      problems.push(`${where}: ${route.public_fields} does not exist in the plugin folder`);
    }
  });
  return problems;
}

function settingTypeMatches(settingType, propertySchema) {
  if (!propertySchema || typeof propertySchema !== 'object') return false;
  const declared = propertySchema.type;
  switch (settingType) {
    case 'string':
      return declared === 'string' && propertySchema.format !== 'secret';
    case 'number':
      return declared === 'number' || declared === 'integer';
    case 'boolean':
      return declared === 'boolean';
    case 'enum':
      return declared === 'string' && Array.isArray(propertySchema.enum);
    case 'secret':
      return declared === 'string' && propertySchema.format === 'secret';
    case 'json':
      return true;
    default:
      return false;
  }
}

// Folder-aware check for the settings schema file. Returns error strings that start with the field path.
export function checkSettingsSchemaFiles(manifest, pluginDir) {
  const problems = [];
  if (manifest.settings_schema === undefined) return problems;
  const where = '/settings_schema';
  const base = fs.realpathSync(pluginDir);
  let text;
  try {
    const real = fs.realpathSync(path.join(base, manifest.settings_schema));
    if (real !== base && !real.startsWith(base + path.sep)) {
      problems.push(`${where}: ${manifest.settings_schema} leaves the plugin folder`);
      return problems;
    }
    if (!fs.statSync(real).isFile()) {
      problems.push(`${where}: ${manifest.settings_schema} is not a file`);
      return problems;
    }
    const size = fs.statSync(real).size;
    if (size > SETTINGS_SCHEMA_MAX_BYTES) {
      problems.push(`${where}: settings schema is ${size} bytes; the limit is ${SETTINGS_SCHEMA_MAX_BYTES}`);
      return problems;
    }
    text = fs.readFileSync(real, 'utf8');
  } catch {
    problems.push(`${where}: ${manifest.settings_schema} does not exist in the plugin folder`);
    return problems;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    problems.push(`${where}: settings schema is not valid JSON (${error.message})`);
    return problems;
  }
  const properties = parsed?.properties;
  if (properties === undefined || typeof properties !== 'object' || Array.isArray(properties)) {
    problems.push(`${where}: settings schema must declare an object properties map`);
    return problems;
  }
  const byKey = new Map((manifest.settings ?? []).map((setting) => [setting.key, setting]));
  for (const [key, schema] of Object.entries(properties)) {
    const setting = byKey.get(key);
    if (!setting) {
      problems.push(`${where}: property "${key}" is not a declared setting`);
      continue;
    }
    if (!settingTypeMatches(setting.type, schema)) {
      problems.push(`${where}: property "${key}" does not match setting type "${setting.type}"`);
    }
  }
  return problems;
}
