const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function identifier(name) {
  if (!IDENTIFIER.test(name)) throw new Error(`"${name}" is not a safe identifier`);
  return name;
}

export function toTs(schema, depth = 0) {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (schema.$ref) return identifier(schema.$ref.split('/').at(-1));
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
  if (schema.oneOf || schema.anyOf) {
    return (schema.oneOf ?? schema.anyOf).map((item) => toTs(item, depth)).join(' | ');
  }
  if (schema.allOf) return schema.allOf.map((item) => `(${toTs(item, depth)})`).join(' & ');
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return [...new Set(types.map((type) => single(type, schema, depth)))].join(' | ');
}

function single(type, schema, depth) {
  if (type === 'string') return 'string';
  if (type === 'integer' || type === 'number') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'null') return 'null';
  if (type === 'array') return `Array<${toTs(schema.items ?? {}, depth + 1)}>`;
  if (type === 'object' || type === undefined) {
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object' && !schema.properties) {
      return `Record<string, ${toTs(schema.additionalProperties, depth + 1)}>`;
    }
    if (schema.additionalProperties === true && !schema.properties) return 'Record<string, unknown>';
    const required = new Set(schema.required ?? []);
    const props = Object.entries(schema.properties ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (props.length === 0 && schema.additionalProperties === false) return 'Record<string, never>';
    if (props.length === 0) return 'Record<string, unknown>';
    const lines = props.map(([key, value]) => {
      const safe = IDENTIFIER.test(key) ? key : JSON.stringify(key);
      const optional = required.has(key) ? '' : '?';
      return `${'  '.repeat(depth + 1)}${safe}${optional}: ${toTs(value, depth + 1)};`;
    });
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      lines.push(`${'  '.repeat(depth + 1)}[key: string]: ${toTs(schema.additionalProperties, depth + 1)};`);
    }
    return `{\n${lines.join('\n')}\n${'  '.repeat(depth)}}`;
  }
  return 'unknown';
}

export function emitComponentTypes(doc) {
  const HEADER =
    '// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.\n';
  const lines = [HEADER];
  const schemas = doc.components?.schemas ?? {};
  for (const name of Object.keys(schemas).sort()) {
    identifier(name);
    lines.push(`export type ${name} = ${toTs(schemas[name])};`, '');
  }
  return lines;
}
