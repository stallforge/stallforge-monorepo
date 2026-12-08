import assert from 'node:assert/strict';
import test from 'node:test';
import { loadStorefrontSpec } from '../src/openapi/load.mjs';

const OPERATION_ID = /^[a-z][A-Za-z0-9]{2,63}$/;

function walk(node, visit, seen = new Set()) {
  if (!node || typeof node !== 'object') return;
  if (seen.has(node)) return;
  seen.add(node);
  visit(node);
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, seen);
    return;
  }
  for (const value of Object.values(node)) walk(value, visit, seen);
}

test('storefront OpenAPI document structure', () => {
  const doc = loadStorefrontSpec();
  assert.equal(doc.openapi, '3.1.0');
  assert.ok(doc.components?.schemas?.MinorUnits);
  assert.ok(doc.components?.schemas?.ErrorEnvelope);

  const ids = new Set();
  const operations = [];
  for (const [apiPath, methods] of Object.entries(doc.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods ?? {})) {
      if (method.startsWith('x-') || method === 'parameters') continue;
      operations.push({ apiPath, method, operation });
    }
  }
  assert.ok(operations.length >= 1);

  for (const { apiPath, method, operation } of operations) {
    assert.match(operation.operationId, OPERATION_ID, `${method} ${apiPath}`);
    assert.equal(ids.has(operation.operationId), false, `duplicate ${operation.operationId}`);
    ids.add(operation.operationId);
    assert.ok(Array.isArray(operation.tags) && operation.tags.length > 0, `${operation.operationId} tags`);
    assert.ok(operation['x-route'], `${operation.operationId} x-route`);
    assert.ok(operation.security, `${operation.operationId} security`);
    const statuses = Object.keys(operation.responses ?? {});
    assert.ok(
      statuses.some((status) => status.startsWith('2')),
      `${operation.operationId} 2xx`,
    );
    assert.ok(statuses.includes('403'), `${operation.operationId} 403`);
    for (const [status, response] of Object.entries(operation.responses)) {
      if (!status.startsWith('4') && !status.startsWith('5')) continue;
      const ref = response.content?.['application/json']?.schema?.$ref;
      assert.equal(ref, '#/components/schemas/ErrorEnvelope', `${operation.operationId} ${status}`);
    }
  }

  walk(doc, (node) => {
    if (node.$ref) {
      assert.match(node.$ref, /^#\/components\//, `bad $ref ${node.$ref}`);
      const parts = node.$ref.slice(2).split('/');
      let cursor = doc;
      for (const part of parts) {
        assert.ok(cursor && typeof cursor === 'object' && part in cursor, `unresolved ${node.$ref}`);
        cursor = cursor[part];
      }
    }
    if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
      if (node.properties) assert.ok('additionalProperties' in node, 'object missing additionalProperties');
    }
  });

  const moneyPattern = doc.components.schemas.MinorUnits.pattern;
  let moneyCopies = 0;
  walk(doc, (node) => {
    if (node && typeof node === 'object' && node.pattern === moneyPattern) moneyCopies += 1;
  });
  assert.equal(moneyCopies, 1, 'MinorUnits pattern must appear once');

  const text = JSON.stringify(doc);
  assert.match(text, /#\/components\/schemas\/MinorUnits/);
  assert.equal(text.includes('unsafe'), false, 'schemas must not contain unsafe');

  for (const { apiPath, operation } of operations) {
    const pathParams = [...apiPath.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    const declared = new Set();
    for (const raw of operation.parameters ?? []) {
      const param = raw?.$ref ? doc.components?.parameters?.[raw.$ref.split('/').at(-1)] : raw;
      if (param?.in === 'path') declared.add(param.name);
    }
    for (const name of pathParams) {
      assert.ok(declared.has(name), `${operation.operationId} missing path param ${name}`);
    }
    const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
    if (bodySchema) {
      walk(bodySchema.$ref ? resolveRef(doc, bodySchema.$ref) : bodySchema, (node) => {
        if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
          if (node.properties) assert.ok('additionalProperties' in node, `${operation.operationId} body open object`);
        }
      });
    }
  }
});

function resolveRef(doc, ref) {
  const parts = ref.slice(2).split('/');
  let cursor = doc;
  for (const part of parts) cursor = cursor[part];
  return cursor;
}
