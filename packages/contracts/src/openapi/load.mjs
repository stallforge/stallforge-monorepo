import fs from 'node:fs';

const SPEC_URL = new URL('../../openapi/storefront.openapi.json', import.meta.url);

export function loadStorefrontSpec() {
  return JSON.parse(fs.readFileSync(SPEC_URL, 'utf8'));
}

function rewriteRefs(value) {
  if (Array.isArray(value)) return value.map((item) => rewriteRefs(item));
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === '$ref' && typeof child === 'string') {
        const match = child.match(/^#\/components\/schemas\/([^/]+)$/);
        if (match) out[key] = `#/$defs/${match[1]}`;
        else out[key] = child;
      } else {
        out[key] = rewriteRefs(child);
      }
    }
    return out;
  }
  return value;
}

function findOperation(spec, operationId) {
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    if (methods === null || typeof methods !== 'object') continue;
    for (const [method, operation] of Object.entries(methods)) {
      if (method.startsWith('x-') || method === 'parameters') continue;
      if (operation?.operationId === operationId) return { path, method, operation };
    }
  }
  return null;
}

export function responseSchemaFor(spec, operationId, status) {
  const found = findOperation(spec, operationId);
  if (!found) throw new Error(`operation ${operationId} was not found`);
  const response = found.operation.responses?.[String(status)];
  if (!response) throw new Error(`operation ${operationId} has no response ${status}`);
  const media = response.content?.['application/json']?.schema;
  if (!media) throw new Error(`operation ${operationId} response ${status} has no application/json schema`);
  const schemas = spec.components?.schemas ?? {};
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    ...rewriteRefs(media),
    $defs: rewriteRefs(schemas),
  };
}
