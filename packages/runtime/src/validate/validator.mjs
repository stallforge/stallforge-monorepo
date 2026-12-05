// Ajv2020 strict, no $data, no format package, OpenAPI keywords as annotations. Query coercion is a per-route choice:
import { createHash } from 'node:crypto';
import AjvModule from 'ajv/dist/2020.js';
import { addFormats } from './formats.mjs';
import { assertSafeSchema } from './schema-safety.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const CACHE_LIMIT = 20_000;
/** @type {Map<string, any>} */
const compiledCache = new Map();
const stats = { compiles: 0, hits: 0 };

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function cacheKey(schema, coerce) {
  const digest = createHash('sha256').update(canonicalJson(schema)).digest('hex');
  return `${coerce ? '1' : '0'}:${digest}`;
}

function makeAjv(coerceTypes) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: false,
    $data: false,
    coerceTypes,
    useDefaults: false,
    removeAdditional: false,
  });
  addFormats(ajv);
  for (const keyword of ['discriminator', 'xml', 'externalDocs', 'example']) ajv.addKeyword({ keyword });
  return ajv;
}

export function validatorStats() {
  return { compiles: stats.compiles, hits: stats.hits };
}

export function createValidator() {
  const instances = { strict: makeAjv(false), coercing: makeAjv(true) };
  return {
    compile(schema, { coerce = false, where = 'schema' } = {}) {
      assertSafeSchema(schema, where);
      const key = cacheKey(schema, coerce === true);
      /** @type {any} */
      let validate = compiledCache.get(key);
      if (validate !== undefined) {
        stats.hits += 1;
      } else {
        try {
          validate = instances[coerce ? 'coercing' : 'strict'].compile(schema);
        } catch (error) {
          throw new TypeError(`${where}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        stats.compiles += 1;
        compiledCache.set(key, validate);
        if (compiledCache.size > CACHE_LIMIT) {
          const oldest = compiledCache.keys().next().value;
          if (oldest !== undefined) compiledCache.delete(oldest);
        }
      }
      return (data) => {
        const value = coerce ? structuredClone(data) : data;
        if (validate(value)) return { ok: true, value };
        const e = validate.errors?.[0];
        const field = !e?.instancePath ? '/' : e.instancePath;
        const extra = e?.keyword === 'additionalProperties' ? ` (${String(e.params.additionalProperty)})` : '';
        return {
          ok: false,
          error: {
            field,
            rule: e?.keyword ?? 'schema',
            message: `${field} ${e?.message ?? 'is not valid'}${extra}`.slice(0, 300),
          },
        };
      };
    },
  };
}
