// Ajv2020 strict, no $data, no format package, OpenAPI keywords as annotations. Query coercion is a per-route choice:
import AjvModule from 'ajv/dist/2020.js';
import { addFormats } from './formats.mjs';
import { assertSafeSchema } from './schema-safety.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;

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

export function createValidator() {
  const instances = { strict: makeAjv(false), coercing: makeAjv(true) };
  return {
    compile(schema, { coerce = false, where = 'schema' } = {}) {
      assertSafeSchema(schema, where);
      let validate;
      try {
        validate = instances[coerce ? 'coercing' : 'strict'].compile(schema);
      } catch (error) {
        throw new TypeError(`${where}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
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
