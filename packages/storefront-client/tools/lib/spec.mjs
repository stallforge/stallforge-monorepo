import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { identifier } from './typescript.mjs';

const UNSUPPORTED = new Set(['discriminator', 'not', 'if', 'patternProperties']);
const OPERATION_ID = /^[a-z][A-Za-z0-9]{2,63}$/;

export function loadSpec(url) {
  const file = typeof url === 'string' && url.startsWith('file:') ? fileURLToPath(url) : url;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function resolveRef(doc, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/components/')) {
    throw new Error(`unsupported $ref ${ref}`);
  }
  const parts = ref.slice(2).split('/');
  let node = doc;
  for (const part of parts) {
    if (node === null || typeof node !== 'object' || !(part in node)) {
      throw new Error(`unresolved $ref ${ref}`);
    }
    node = node[part];
  }
  return node;
}

function walkSchema(schema, visit, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return;
  if (seen.has(schema)) return;
  seen.add(schema);
  visit(schema);
  if (schema.$ref) return;
  for (const key of ['items', 'additionalProperties', 'not', 'if', 'then', 'else']) {
    if (schema[key] && typeof schema[key] === 'object') walkSchema(schema[key], visit, seen);
  }
  for (const key of ['oneOf', 'anyOf', 'allOf', 'prefixItems']) {
    if (Array.isArray(schema[key])) for (const item of schema[key]) walkSchema(item, visit, seen);
  }
  if (schema.properties) for (const value of Object.values(schema.properties)) walkSchema(value, visit, seen);
  if (schema.patternProperties) {
    for (const value of Object.values(schema.patternProperties)) walkSchema(value, visit, seen);
  }
}

function resolveParam(doc, param) {
  if (param?.$ref) return resolveRef(doc, param.$ref);
  return param;
}

export function operationsOf(doc) {
  const out = [];
  for (const [apiPath, methods] of Object.entries(doc.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods ?? {})) {
      if (method.startsWith('x-') || method === 'parameters') continue;
      if (!operation || typeof operation !== 'object') continue;
      const parameters = [...(methods.parameters ?? []), ...(operation.parameters ?? [])].map((param) =>
        resolveParam(doc, param),
      );
      out.push({
        operationId: operation.operationId,
        method: method.toUpperCase(),
        path: apiPath,
        tags: operation.tags ?? [],
        summary: operation.summary ?? '',
        description: operation.description ?? '',
        parameters,
        requestBody: operation.requestBody,
        responses: operation.responses ?? {},
        security: operation.security ?? [],
        route: operation['x-route'],
      });
    }
  }
  return out.sort((a, b) => {
    const tagA = a.tags[0] ?? '';
    const tagB = b.tags[0] ?? '';
    if (tagA !== tagB) return tagA < tagB ? -1 : 1;
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    return a.method < b.method ? -1 : a.method > b.method ? 1 : 0;
  });
}

/** Return lint problems for a storefront OpenAPI document. Call lintSpec before writing. */
export function lintSpec(doc) {
  const problems = [];
  const seenIds = new Map();
  const schemas = doc.components?.schemas ?? {};

  for (const [name, schema] of Object.entries(schemas)) {
    try {
      identifier(name);
    } catch {
      problems.push(`schema name "${name}" is not a safe identifier`);
    }
    walkSchema(schema, (node) => {
      for (const key of UNSUPPORTED) if (key in node) problems.push(`unsupported keyword "${key}" in schema ${name}`);
      if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
        if (!('additionalProperties' in node) && node.properties) {
          problems.push(`schema ${name} object is missing additionalProperties`);
        }
      }
      if (node.$ref) {
        try {
          resolveRef(doc, node.$ref);
        } catch (error) {
          problems.push(error.message);
        }
      }
    });
  }

  for (const op of operationsOf(doc)) {
    if (!op.operationId) problems.push(`${op.method} ${op.path}: missing operationId`);
    else {
      if (!OPERATION_ID.test(op.operationId)) {
        problems.push(`${op.method} ${op.path}: operationId "${op.operationId}" is invalid`);
      }
      try {
        identifier(op.operationId);
      } catch {
        problems.push(`${op.method} ${op.path}: operationId "${op.operationId}" is not a safe identifier`);
      }
      if (seenIds.has(op.operationId)) {
        problems.push(`duplicate operationId "${op.operationId}"`);
      } else {
        seenIds.set(op.operationId, true);
      }
    }
    if (!op.route) problems.push(`${op.operationId ?? op.path}: missing x-route`);
    if (!Array.isArray(op.tags) || op.tags.length === 0) {
      problems.push(`${op.operationId ?? op.path}: tags must be non-empty`);
    }
    if (!op.security) problems.push(`${op.operationId ?? op.path}: missing security`);
    const statuses = Object.keys(op.responses ?? {});
    if (statuses.length === 0) problems.push(`${op.operationId ?? op.path}: response without a status key`);
    if (!statuses.some((status) => status.startsWith('2'))) {
      problems.push(`${op.operationId ?? op.path}: missing 2xx response`);
    }

    const pathNames = [...op.path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]);
    const declaredPath = new Set(op.parameters.filter((param) => param.in === 'path').map((param) => param.name));
    for (const name of pathNames) {
      if (!declaredPath.has(name)) {
        problems.push(`${op.operationId ?? op.path}: path parameter {${name}} is not declared`);
      }
    }

    for (const param of op.parameters) {
      if (param?.$ref) {
        try {
          resolveRef(doc, param.$ref);
        } catch (error) {
          problems.push(error.message);
        }
      }
      if (param?.schema) {
        walkSchema(param.schema, (node) => {
          for (const key of UNSUPPORTED) {
            if (key in node) problems.push(`unsupported keyword "${key}" in ${op.operationId} parameter`);
          }
          if (node.$ref) {
            try {
              resolveRef(doc, node.$ref);
            } catch (error) {
              problems.push(error.message);
            }
          }
          if (
            (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) &&
            node.properties
          ) {
            if (!('additionalProperties' in node)) {
              problems.push(`${op.operationId}: object schema missing additionalProperties`);
            }
          }
        });
      }
    }

    for (const response of Object.values(op.responses ?? {})) {
      const schema = response?.content?.['application/json']?.schema;
      if (!schema) continue;
      walkSchema(schema, (node) => {
        for (const key of UNSUPPORTED) {
          if (key in node) problems.push(`unsupported keyword "${key}" in ${op.operationId} response`);
        }
        if (node.$ref) {
          try {
            resolveRef(doc, node.$ref);
          } catch (error) {
            problems.push(error.message);
          }
        }
        if ((node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) && node.properties) {
          if (!('additionalProperties' in node)) {
            problems.push(`${op.operationId}: object schema missing additionalProperties`);
          }
        }
      });
    }

    const bodySchema = op.requestBody?.content?.['application/json']?.schema;
    if (bodySchema) {
      walkSchema(bodySchema, (node) => {
        for (const key of UNSUPPORTED) {
          if (key in node) problems.push(`unsupported keyword "${key}" in ${op.operationId} body`);
        }
        if (node.$ref) {
          try {
            resolveRef(doc, node.$ref);
          } catch (error) {
            problems.push(error.message);
          }
        }
      });
    }
  }

  return [...new Set(problems)];
}
