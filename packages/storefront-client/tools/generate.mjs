// Generated-file emitter for the storefront OpenAPI document.
// Usage: node tools/generate.mjs --write | --check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPO_ROOT = path.resolve(ROOT, '../..');
const HEADER =
  '// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.\n';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function identifier(name) {
  if (!IDENTIFIER.test(name)) throw new Error(`"${name}" is not a safe identifier`);
  return name;
}

function toTs(schema, depth = 0) {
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
    const props = Object.entries(schema.properties ?? {});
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

function operationsOf(doc) {
  const out = [];
  for (const [apiPath, methods] of Object.entries(doc.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods ?? {})) {
      if (method.startsWith('x-') || method === 'parameters') continue;
      if (!operation || typeof operation !== 'object') continue;
      const parameters = [...(methods.parameters ?? []), ...(operation.parameters ?? [])].map((param) => {
        if (param.$ref) {
          const name = param.$ref.split('/').at(-1);
          const resolved = doc.components?.parameters?.[name];
          if (!resolved) throw new Error(`unresolved parameter ref ${param.$ref}`);
          return resolved;
        }
        return param;
      });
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

function pascal(operationId) {
  return identifier(operationId[0].toUpperCase() + operationId.slice(1));
}

function emitTypes(doc) {
  const lines = [HEADER];
  const schemas = doc.components?.schemas ?? {};
  for (const name of Object.keys(schemas).sort()) {
    identifier(name);
    lines.push(`export type ${name} = ${toTs(schemas[name])};`, '');
  }
  for (const op of operationsOf(doc)) {
    const inputName = `${pascal(op.operationId)}Input`;
    const fields = [];
    for (const param of op.parameters) {
      const optional = param.required ? '' : '?';
      fields.push(`  ${identifier(param.name)}${optional}: ${toTs(param.schema ?? { type: 'string' })};`);
    }
    fields.push('  cartToken?: string;');
    fields.push('  customerSession?: string;');
    fields.push('  idempotencyKey?: string;');
    if (op.requestBody) fields.push('  body?: unknown;');
    lines.push(`export type ${inputName} = {`, ...fields, '};', '');
  }
  return `${lines.join('\n').replace(/\s+\n/g, '\n')}\n`;
}

function emitClientMjs(doc) {
  const ops = operationsOf(doc);
  const lines = [
    HEADER,
    "import { createCaller, StorefrontNetworkError, readSessionToken } from '../runtime.mjs';",
    '',
    'export const OPERATIONS = Object.freeze({',
  ];
  for (const op of ops) {
    identifier(op.operationId);
    const params = op.parameters.map((param) => ({
      in: param.in,
      name: param.name,
      required: Boolean(param.required),
    }));
    const successStatuses = Object.keys(op.responses)
      .filter((status) => status.startsWith('2') || status.startsWith('3'))
      .map((status) => Number(status));
    lines.push(
      `  ${op.operationId}: Object.freeze({`,
      `    method: ${JSON.stringify(op.method)},`,
      `    path: ${JSON.stringify(op.path)},`,
      `    params: Object.freeze(${JSON.stringify(params)}.map((item) => Object.freeze(item))),`,
      `    body: ${op.requestBody ? 'true' : 'false'},`,
      `    security: Object.freeze(${JSON.stringify(op.security)}),`,
      `    successStatuses: Object.freeze(${JSON.stringify(successStatuses)}),`,
      '  }),',
    );
  }
  lines.push('});', '');
  lines.push('export function createStorefrontClient(options) {');
  lines.push('  const invoke = createCaller({ ...options, operations: OPERATIONS });');
  lines.push('  return Object.freeze({');
  for (const op of ops) {
    lines.push(
      `    ${op.operationId}: (input = {}, init = {}) => invoke(${JSON.stringify(op.operationId)}, input, init),`,
    );
  }
  lines.push('  });');
  lines.push('}');
  lines.push('');
  lines.push('export { StorefrontNetworkError, readSessionToken };');
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function emitClientDts(doc) {
  const ops = operationsOf(doc);
  const lines = [
    HEADER,
    "import type { ErrorEnvelope } from './types.js';",
    '',
    'export type StorefrontSuccess<T> = { ok: true; status: number; body: T; headers: Headers };',
    "export type StorefrontFailure = { ok: false; status: number; error: ErrorEnvelope['error']; headers: Headers };",
    '',
  ];
  for (const op of ops) {
    const name = pascal(op.operationId);
    const arms = [];
    for (const [status, response] of Object.entries(op.responses)) {
      const schema = response.content?.['application/json']?.schema;
      const body = schema ? toTs(schema) : 'unknown';
      if (status.startsWith('2') || status.startsWith('3')) {
        arms.push(`(StorefrontSuccess<${body}> & { status: ${status} })`);
      } else {
        arms.push(`(StorefrontFailure & { status: ${status} })`);
      }
    }
    lines.push(`export type ${name}Result =`);
    lines.push(`  | ${arms.join('\n  | ') || 'StorefrontFailure'};`);
    lines.push(`export type ${name}Input = import('./types.js').${name}Input;`);
    lines.push('');
  }
  lines.push('export declare const OPERATIONS: Readonly<Record<string, Readonly<{');
  lines.push('  method: string;');
  lines.push('  path: string;');
  lines.push('  params: ReadonlyArray<{ in: string; name: string; required: boolean }>;');
  lines.push('  body: boolean;');
  lines.push('  security: ReadonlyArray<Record<string, readonly string[]>>;');
  lines.push('  successStatuses: ReadonlyArray<number>;');
  lines.push('}>>>;');
  lines.push('');
  lines.push('export declare function createStorefrontClient(options: {');
  lines.push('  baseUrl: string;');
  lines.push('  publishableKey: string;');
  lines.push('  origin?: string;');
  lines.push('  fetch?: typeof fetch;');
  lines.push('}): {');
  for (const op of ops) {
    const name = pascal(op.operationId);
    lines.push(
      `  ${op.operationId}: (input?: ${name}Input, init?: { signal?: AbortSignal }) => Promise<${name}Result>;`,
    );
  }
  lines.push('};');
  lines.push('');
  lines.push('export declare class StorefrontNetworkError extends Error {');
  lines.push('  constructor(message: string, options?: { cause?: unknown });');
  lines.push('}');
  lines.push('export declare function readSessionToken(headers: Headers): string | null;');
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function exampleValue(schema) {
  if (!schema || typeof schema !== 'object') return 'example';
  if (schema.example !== undefined) return schema.example;
  if (schema.$ref) return 'example';
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes('integer') || types.includes('number')) return 1;
  if (types.includes('boolean')) return true;
  if (types.includes('array')) return [];
  if (types.includes('object')) return {};
  return 'example';
}

function emitReference(doc) {
  const ops = operationsOf(doc);
  const byTag = new Map();
  for (const op of ops) {
    const tag = op.tags[0] ?? 'Other';
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(op);
  }
  const lines = [
    '---',
    'title: API reference',
    'section: API',
    'order: 11',
    '---',
    '',
    '# API reference',
    '',
    'Generated from the storefront OpenAPI document. Do not edit this page by hand.',
    '',
    `Document version: ${doc.info?.version ?? 'unknown'}.`,
    '',
  ];
  for (const tag of [...byTag.keys()].sort()) {
    lines.push(`## ${tag}`, '');
    for (const op of byTag.get(tag)) {
      lines.push(`### \`${op.method} ${op.path}\``, '');
      if (op.summary) lines.push(op.summary, '');
      if (op.description) lines.push(op.description, '');
      lines.push('| Parameter | In | Required | Type |', '| --- | --- | --- | --- |');
      for (const param of op.parameters) {
        lines.push(
          `| \`${param.name}\` | ${param.in} | ${param.required ? 'yes' : 'no'} | \`${toTs(param.schema ?? { type: 'string' })}\` |`,
        );
      }
      if (op.parameters.length === 0) lines.push('| _(none)_ | | | |');
      lines.push('', '| Status | Description |', '| --- | --- |');
      for (const [status, response] of Object.entries(op.responses)) {
        lines.push(`| ${status} | ${response.description ?? ''} |`);
      }
      const server = doc.servers?.[0]?.url ?? 'https://shop-api.example.test';
      const query = op.parameters
        .filter((param) => param.in === 'query')
        .map((param) => `${param.name}=${encodeURIComponent(String(exampleValue(param.schema)))}`)
        .join('&');
      const url = `${server}${op.path}${query ? `?${query}` : ''}`;
      lines.push(
        '',
        '```bash',
        `curl -sS '${url}' \\`,
        "  -H 'X-Publishable-Key: example' \\",
        "  -H 'Origin: https://shop.example.test'",
        '```',
        '',
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

export function generate(doc) {
  return {
    'src/generated/types.d.ts': emitTypes(doc),
    'src/generated/client.mjs': emitClientMjs(doc),
    'src/generated/client.d.ts': emitClientDts(doc),
    'docs/api-reference.md': emitReference(doc),
  };
}

function loadDoc() {
  const resolved = import.meta.resolve('#contracts/openapi/storefront.openapi.json');
  return JSON.parse(fs.readFileSync(fileURLToPath(resolved), 'utf8'));
}

function writeMap(files) {
  for (const [rel, contents] of Object.entries(files)) {
    const full = rel.startsWith('docs/') ? path.join(REPO_ROOT, rel) : path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  }
}

function checkMap(files) {
  const problems = [];
  for (const [rel, contents] of Object.entries(files)) {
    const full = rel.startsWith('docs/') ? path.join(REPO_ROOT, rel) : path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      problems.push(`${rel}: missing`);
      continue;
    }
    const current = fs.readFileSync(full, 'utf8');
    if (current !== contents) problems.push(`${rel}: stale`);
  }
  return problems;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const doc = loadDoc();
  const files = generate(doc);
  if (process.argv.includes('--write')) {
    writeMap(files);
    console.log(`wrote ${Object.keys(files).length} generated files`);
  } else if (process.argv.includes('--check')) {
    const problems = checkMap(files);
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    console.log('generated files match the storefront OpenAPI document');
  } else {
    console.error('usage: node tools/generate.mjs --write | --check');
    process.exit(2);
  }
}
