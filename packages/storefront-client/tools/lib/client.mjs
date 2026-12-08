import { operationsOf } from './spec.mjs';
import { emitComponentTypes, identifier, toTs } from './typescript.mjs';

const HEADER =
  '// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.\n';
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function pascal(operationId) {
  return identifier(operationId[0].toUpperCase() + operationId.slice(1));
}

function fieldKey(name) {
  return IDENTIFIER.test(name) ? name : JSON.stringify(name);
}

function bodySchema(requestBody) {
  return requestBody?.content?.['application/json']?.schema;
}

export function emitTypes(doc) {
  const lines = emitComponentTypes(doc);
  for (const op of operationsOf(doc)) {
    const inputName = `${pascal(op.operationId)}Input`;
    const fields = [];
    for (const param of op.parameters) {
      const optional = param.required ? '' : '?';
      fields.push(`  ${fieldKey(param.name)}${optional}: ${toTs(param.schema ?? { type: 'string' })};`);
    }
    fields.push('  cartToken?: string;');
    fields.push('  customerSession?: string;');
    fields.push('  idempotencyKey?: string;');
    const body = bodySchema(op.requestBody);
    if (body) fields.push(`  body?: ${toTs(body)};`);
    lines.push(`export type ${inputName} = {`, ...fields, '};', '');
  }
  return `${lines.join('\n').replace(/\s+\n/g, '\n')}\n`;
}

export function emitClientMjs(doc) {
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
      `    body: ${bodySchema(op.requestBody) ? 'true' : 'false'},`,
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

export function emitClientDts(doc) {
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
