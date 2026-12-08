// Compile and validate settings forms on the server. The browser never evaluates a schema.
import fs from 'node:fs';
import path from 'node:path';
import AjvModule from 'ajv/dist/2020.js';
import { SETTINGS_SCHEMA_MAX_BYTES } from '#contracts/admin/limits';
import { evaluatePredicate } from '#contracts/admin/predicate';
import { addFormats } from '../../validate/formats.mjs';
import { assertSafeSchema } from '../../validate/schema-safety.mjs';
import { buildCoreForm } from './core-schema.mjs';
import { synthesizeSchema } from './synthesize.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;

export const FORM_BODY_MAX_BYTES = 256 * 1024;
export const FORM_VALUES_MAX_KEYS = 500;
export const FORM_VALIDATE_MAX_MS = 200;
export const FORM_SECRET_MAX_CHARS = 4096;
export const FORM_ERROR_CAP = 100;

/** @type {Map<string, { mtimeMs: number, schema: object, ui: object }>} */
const fileCache = new Map();

function makeFormAjv() {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    $data: false,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
  });
  addFormats(ajv);
  ajv.addFormat('secret', { type: 'string', validate: () => true });
  for (const keyword of ['discriminator', 'xml', 'externalDocs', 'example', 'x-secret']) {
    ajv.addKeyword({ keyword });
  }
  return ajv;
}

const formAjv = makeFormAjv();

function isSecretProperty(schema) {
  return schema?.format === 'secret' || schema?.['x-secret'] === true || schema?.writeOnly === true;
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
      return declared === 'string' && (propertySchema.format === 'secret' || propertySchema['x-secret'] === true);
    case 'json':
      return true;
    default:
      return false;
  }
}

function refuse(owner, reason) {
  return { ok: false, error: `settings form for ${owner}: ${reason}` };
}

function readJsonCapped(filePath, cap, label) {
  const stat = fs.statSync(filePath);
  if (stat.size > cap) throw new Error(`${label} is ${stat.size} bytes; the limit is ${cap}`);
  const cached = fileCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached;
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const entry = { mtimeMs: stat.mtimeMs, schema: parsed, ui: parsed };
  fileCache.set(filePath, entry);
  return entry;
}

function loadSchemaFile(pluginDir, relative, label) {
  const base = fs.realpathSync(pluginDir);
  const real = fs.realpathSync(path.join(base, relative));
  if (real !== base && !real.startsWith(base + path.sep)) {
    throw new Error(`${label} leaves the plugin folder`);
  }
  if (!fs.statSync(real).isFile()) throw new Error(`${label} is not a file`);
  const stat = fs.statSync(real);
  if (stat.size > SETTINGS_SCHEMA_MAX_BYTES) {
    throw new Error(`${label} is ${stat.size} bytes; the limit is ${SETTINGS_SCHEMA_MAX_BYTES}`);
  }
  const cached = fileCache.get(real);
  if (cached && cached.mtimeMs === stat.mtimeMs) return { path: real, value: cached.schema, mtimeMs: stat.mtimeMs };
  const value = JSON.parse(fs.readFileSync(real, 'utf8'));
  fileCache.set(real, { mtimeMs: stat.mtimeMs, schema: value, ui: value });
  return { path: real, value, mtimeMs: stat.mtimeMs };
}

/**
 * Load a settings group description for an owner. Does not throw for compile failures — returns error text.
 * @param {{ owner: string, manifest?: object | null, pluginDir?: string | null }} input
 */
export function loadGroup({ owner, manifest = null, pluginDir = null }) {
  if (owner === 'core') {
    const core = buildCoreForm();
    return {
      owner: 'core',
      title_key: core.title_key,
      source: core.source,
      schema: core.schema,
      ui_schema: core.ui_schema,
      settings: core.settings,
      error: null,
    };
  }

  if (!manifest) {
    return {
      owner,
      title_key: `${owner}.settings.title`,
      source: 'none',
      schema: null,
      ui_schema: {},
      settings: [],
      error: null,
    };
  }

  const settings = manifest.settings ?? [];
  const title_key = `${owner}.settings.title`;

  if (manifest.settings_schema) {
    if (!pluginDir) {
      return {
        owner,
        title_key,
        source: 'schema',
        schema: null,
        ui_schema: {},
        settings,
        error: refuse(owner, 'plugin folder is missing').error,
      };
    }
    try {
      const schemaFile = loadSchemaFile(pluginDir, manifest.settings_schema, 'settings schema');
      let ui_schema = {};
      if (manifest.ui_schema) {
        const uiFile = loadSchemaFile(pluginDir, manifest.ui_schema, 'ui schema');
        ui_schema = uiFile.value;
      }
      return {
        owner,
        title_key,
        source: 'schema',
        schema: schemaFile.value,
        ui_schema,
        settings,
        schemaPath: schemaFile.path,
        schemaMtimeMs: schemaFile.mtimeMs,
        error: null,
      };
    } catch (error) {
      return {
        owner,
        title_key,
        source: 'schema',
        schema: null,
        ui_schema: {},
        settings,
        error: refuse(owner, error instanceof Error ? error.message : String(error)).error,
      };
    }
  }

  if (settings.length > 0) {
    const { schema, ui_schema } = synthesizeSchema(settings, { owner });
    return { owner, title_key, source: 'declared', schema, ui_schema, settings, error: null };
  }

  return { owner, title_key, source: 'none', schema: null, ui_schema: {}, settings: [], error: null };
}

/**
 * Compile a loaded group into a validator. Returns { ok, compiled?, error? }.
 */
export function compileForm(group) {
  const owner = group.owner;
  if (group.error) return { ok: false, error: group.error };
  if (group.source === 'none' || group.schema === null) {
    return { ok: false, error: refuse(owner, 'no settings schema').error };
  }

  const schema = group.schema;
  try {
    if (Buffer.byteLength(JSON.stringify(schema)) > SETTINGS_SCHEMA_MAX_BYTES) {
      return { ok: false, error: refuse(owner, `schema exceeds ${SETTINGS_SCHEMA_MAX_BYTES} bytes`).error };
    }

    // Reject remote / external refs and $data before Ajv.
    const walk = (node, pathParts) => {
      if (node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) walk(node[i], [...pathParts, String(i)]);
        return;
      }
      if ('$data' in node) throw new Error(`$data is not allowed at ${pathParts.join('/') || '/'}`);
      if (
        typeof node.$ref === 'string' &&
        (node.$ref.startsWith('http:') || node.$ref.startsWith('https:') || node.$ref.includes('://'))
      ) {
        throw new Error(`remote $ref is not allowed at ${pathParts.join('/') || '/'}`);
      }
      if (typeof node.$ref === 'string' && !node.$ref.startsWith('#')) {
        throw new Error(`external $ref is not allowed at ${pathParts.join('/') || '/'}`);
      }
      for (const [key, value] of Object.entries(node)) walk(value, [...pathParts, key]);
    };
    walk(schema, []);

    assertSafeSchema(schema, `settings:${owner}`);

    const properties = schema.properties;
    if (properties === undefined || typeof properties !== 'object' || Array.isArray(properties)) {
      return { ok: false, error: refuse(owner, 'schema must declare an object properties map').error };
    }

    const byKey = new Map((group.settings ?? []).map((setting) => [setting.key, setting]));
    for (const [key, propertySchema] of Object.entries(properties)) {
      const setting = byKey.get(key);
      if (!setting) {
        return { ok: false, error: refuse(owner, `property "${key}" is not a declared setting`).error };
      }
      if (!settingTypeMatches(setting.type, propertySchema)) {
        return {
          ok: false,
          error: refuse(owner, `property "${key}" does not match setting type "${setting.type}"`).error,
        };
      }
    }

    let validate;
    try {
      validate = formAjv.compile(schema);
    } catch (error) {
      return {
        ok: false,
        error: refuse(owner, error instanceof Error ? error.message : String(error)).error,
      };
    }

    const secretKeys = new Set();
    const visibleWhen = {};
    const required = new Set(schema.required ?? []);
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (isSecretProperty(propertySchema)) secretKeys.add(key);
      const hint = group.ui_schema?.[key]?.visibleWhen;
      if (hint !== undefined) visibleWhen[key] = hint;
    }
    for (const setting of group.settings ?? []) {
      if (setting.required === true) required.add(setting.key);
    }

    return {
      ok: true,
      compiled: {
        owner,
        source: group.source,
        schema,
        ui_schema: group.ui_schema ?? {},
        settings: group.settings ?? [],
        validate,
        secretKeys,
        visibleWhen,
        required,
      },
    };
  } catch (error) {
    return { ok: false, error: refuse(owner, error instanceof Error ? error.message : String(error)).error };
  }
}

export function mergeValues(stored, incoming) {
  return { ...(stored ?? {}), ...(incoming ?? {}) };
}

function ajvErrorsToEntries(errors) {
  const out = [];
  for (const e of errors ?? []) {
    const path = !e.instancePath ? '/' : e.instancePath;
    out.push({
      path,
      code: e.keyword ?? 'schema',
      params: e.params ?? {},
      message: e.message ? `${e.message[0].toUpperCase()}${e.message.slice(1)}.` : 'Is not valid.',
    });
    if (out.length >= FORM_ERROR_CAP) break;
  }
  return out;
}

function fieldNameFromPath(instancePath) {
  if (!instancePath || instancePath === '/') return null;
  const parts = instancePath.split('/').filter(Boolean);
  return parts[0] ?? null;
}

/**
 * @param {object} compiled
 * @param {object} merged plain values (no secrets)
 * @param {{ secrets?: Record<string, string | null | undefined>, storedSecrets?: Record<string, boolean> }} [options]
 */
export function validateValues(compiled, merged, options = {}) {
  const values = merged ?? {};
  const keys = Object.keys(values);
  if (keys.length > FORM_VALUES_MAX_KEYS) {
    return {
      valid: false,
      errors: [
        {
          path: '/',
          code: 'tooManyProperties',
          params: { limit: FORM_VALUES_MAX_KEYS },
          message: `Must have at most ${FORM_VALUES_MAX_KEYS} keys.`,
        },
      ],
    };
  }

  const secretsIn = options.secrets ?? {};
  const storedSecrets = options.storedSecrets ?? {};
  const started = Date.now();

  // Drop secret keys from the object Ajv sees.
  const data = { ...values };
  for (const key of compiled.secretKeys) delete data[key];

  let ok;
  try {
    ok = compiled.validate(data);
  } catch (error) {
    return {
      valid: false,
      errors: [
        {
          path: '/',
          code: 'bad_input',
          params: {},
          message: error instanceof Error ? error.message.slice(0, 300) : 'Validation failed.',
        },
      ],
    };
  }

  if (Date.now() - started > FORM_VALIDATE_MAX_MS) {
    return {
      valid: false,
      errors: [
        {
          path: '/',
          code: 'bad_input',
          params: { limit_ms: FORM_VALIDATE_MAX_MS },
          message: `Validation exceeded ${FORM_VALIDATE_MAX_MS} ms.`,
        },
      ],
    };
  }

  let errors = ok ? [] : ajvErrorsToEntries(compiled.validate.errors);

  // Hidden-field rule: required errors for fields that are not visible under merged values are dropped.
  // Values for hidden fields are still type-checked when present (kept).
  errors = errors.filter((entry) => {
    if (entry.code !== 'required') return true;
    const missing = entry.params?.missingProperty;
    if (typeof missing !== 'string') return true;
    const predicate = compiled.visibleWhen[missing];
    if (predicate === undefined) return true;
    try {
      return evaluatePredicate(predicate, values) === true;
    } catch {
      return true;
    }
  });

  // Secret required / supplied checks.
  for (const key of compiled.secretKeys) {
    const supplied = secretsIn[key];
    if (supplied === null) continue; // clear marker handled by save route
    if (supplied !== undefined) {
      if (typeof supplied !== 'string' || supplied === '' || supplied.length > FORM_SECRET_MAX_CHARS) {
        errors.push({
          path: `/${key}`,
          code: 'format',
          params: { limit: FORM_SECRET_MAX_CHARS },
          message: `Must be a non-empty string up to ${FORM_SECRET_MAX_CHARS} characters.`,
        });
      }
      continue;
    }
    if (compiled.required.has(key) && storedSecrets[key] !== true) {
      const predicate = compiled.visibleWhen[key];
      let visible = true;
      if (predicate !== undefined) {
        try {
          visible = evaluatePredicate(predicate, values) === true;
        } catch {
          visible = true;
        }
      }
      if (visible) {
        errors.push({
          path: `/${key}`,
          code: 'required',
          params: { missingProperty: key },
          message: 'Must have required property.',
        });
      }
    }
  }

  if (errors.length > FORM_ERROR_CAP) errors = errors.slice(0, FORM_ERROR_CAP);
  return { valid: errors.length === 0, errors };
}

/** Test helper: clear the mtime cache. */
export function clearFormCache() {
  fileCache.clear();
}

// Silence unused helper in production builds that tree-shake tests.
void readJsonCapped;
void fieldNameFromPath;
