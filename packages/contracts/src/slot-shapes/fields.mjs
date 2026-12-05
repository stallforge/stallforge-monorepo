// Compiles the compact field notation of a slot shape into JSON Schema (draft 2020-12).
// Inputs refuse unknown keys; outputs allow extra keys but still require every non-optional key.
const TIME = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})$';

const BASES = {
  string: () => ({ type: 'string', maxLength: 2000 }),
  text: () => ({ type: 'string', maxLength: 200000 }),
  id: () => ({ type: 'string', minLength: 1, maxLength: 200 }),
  key: () => ({ type: 'string', minLength: 1, maxLength: 500 }),
  currency: () => ({ type: 'string', pattern: '^[A-Z]{3}$' }),
  minor: () => ({ type: 'string', pattern: '^(0|[1-9][0-9]{0,17})$' }),
  decimal: () => ({ type: 'string', pattern: '^(0|[1-9][0-9]{0,11})(\\.[0-9]{1,12})?$' }),
  number: () => ({ type: 'number' }),
  bool: () => ({ type: 'boolean' }),
  time: () => ({ type: 'string', pattern: TIME }),
  date: () => ({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
  b64: () => ({ type: 'string', maxLength: 1400000, pattern: '^[A-Za-z0-9+/]*={0,2}$' }),
  json: () => ({}),
  obj: () => ({ type: 'object' }),
  map: () => ({ type: 'object', maxProperties: 200, additionalProperties: { type: 'string', maxLength: 2000 } }),
};

function scalar(text, where) {
  let body = text;
  let nullable = false;
  if (body.endsWith('|null')) {
    nullable = true;
    body = body.slice(0, -5);
  }
  const [base, ...args] = body.split(':');
  let schema;
  if (base === 'int') {
    if (args.length > 2 || args.some((item) => !/^-?\d+$/.test(item)))
      throw new Error(`${where}: bad int bounds in "${text}"`);
    schema = { type: 'integer' };
    if (args[0] !== undefined) schema.minimum = Number(args[0]);
    if (args[1] !== undefined) schema.maximum = Number(args[1]);
  } else if (base === 'enum') {
    const values = (args[0] ?? '').split(',').filter(Boolean);
    if (values.length === 0 || args.length > 1)
      throw new Error(`${where}: enum needs values, as in enum:a,b in "${text}"`);
    schema = { enum: values };
  } else if (Object.hasOwn(BASES, base) && args.length === 0) {
    schema = BASES[base]();
  } else {
    throw new Error(`${where}: unknown field type "${text}"`);
  }
  return nullable ? { anyOf: [schema, { type: 'null' }] } : schema;
}

export function specToSchema(spec, mode, where = '') {
  if (typeof spec === 'string') return scalar(spec, where || '/');
  if (Array.isArray(spec)) {
    if (spec.length !== 1) throw new Error(`${where}: a list spec has exactly one element`);
    return { type: 'array', maxItems: 1000, items: specToSchema(spec[0], mode, `${where}[]`) };
  }
  if (spec !== null && typeof spec === 'object') return fieldsToSchema(spec, mode, where);
  throw new Error(`${where}: a field spec is a string, a one-element list or an object`);
}

export function fieldsToSchema(fields, mode, where = '') {
  const properties = {};
  const required = [];
  for (const [rawKey, spec] of Object.entries(fields)) {
    const optional = rawKey.endsWith('?');
    const key = optional ? rawKey.slice(0, -1) : rawKey;
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(key)) throw new Error(`${where}/${rawKey}: field names are snake_case words`);
    properties[key] = specToSchema(spec, mode, `${where}/${key}`);
    if (!optional) required.push(key);
  }
  const schema = { type: 'object', additionalProperties: mode === 'output', properties };
  if (required.length > 0) schema.required = required;
  return schema;
}
