// Generic batch route: each operation is its own request through the same route layer, so the target route's own
// policy, schema check, rate limits and idempotency apply. Rules: the bulk section of the API conventions contract.
import { summarizeBulk } from '#contracts/src/api/conventions.mjs';
import { HttpError } from './errors.mjs';
import { defineRoute, STAGES } from './route.mjs';

const MAX_OPERATIONS = 50;
const MAX_KEY_LENGTH = 200;
// Nothing else is forwarded; in particular no publishable key, so a publishable route refuses an operation.
const FORWARDED = ['authorization', 'cookie', 'api-version', 'x-tenant-id', 'x-store-id'];
const NAME = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,40}$', maxLength: 41 };
const ID = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$', maxLength: 64 };
const OPERATION = {
  type: 'object',
  additionalProperties: false,
  required: ['op'],
  properties: {
    op: { type: 'string', enum: ['create', 'update', 'delete'] },
    id: ID,
    body: { type: 'object', additionalProperties: true },
  },
};

function shapeOf(operation, index) {
  const { op, id, body } = operation;
  const fail = (why) => new HttpError('bad_input', `Operation ${index}: ${why}`, { details: { index } });
  if (op === 'create' && (id !== undefined || body === undefined)) throw fail('create takes a body and no id.');
  if (op === 'update' && (id === undefined || body === undefined)) throw fail('update takes an id and a body.');
  if (op === 'delete' && (id === undefined || body !== undefined)) throw fail('delete takes an id and no body.');
}

// The target is always a plugin resource path, so the batch and auth prefixes can never be reached.
function targetOf(plugin, resource, { op, id }) {
  const base = `/plugins/${plugin}/${resource}`;
  if (op === 'create') return { method: 'POST', path: base };
  return { method: op === 'update' ? 'PUT' : 'DELETE', path: `${base}/${encodeURIComponent(id)}` };
}

async function outcomeOf(response) {
  const text = await response.text();
  const isJson = (response.headers.get('content-type') ?? '').includes('json');
  let json = null;
  if (text !== '' && isJson) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (response.status < 400) {
    const plain = json !== null && typeof json === 'object' && !Array.isArray(json);
    return { status: response.status, ...(plain ? { body: json } : {}) };
  }
  // The contract wants an error envelope on every failed item; a body without one gets a closed-list code.
  const error = json?.error ?? {
    code: response.status >= 500 ? 'internal_error' : 'bad_input',
    message: 'The operation failed.',
  };
  return { status: response.status, error };
}

export function createBulkRoutes(get) {
  return [
    defineRoute({
      method: 'POST',
      path: '/api/batch/:plugin/:resource',
      stages: STAGES,
      policy: { authenticated: true },
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['plugin', 'resource'],
          properties: { plugin: NAME, resource: NAME },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['operations'],
          properties: {
            atomic: { type: 'boolean' },
            operations: { type: 'array', minItems: 1, maxItems: MAX_OPERATIONS, items: OPERATION },
          },
        },
      },
      handler: async (ctx) => {
        if (ctx.body.atomic !== false)
          throw new HttpError('bad_input', 'This route runs each operation on its own; send atomic: false.', {
            details: { reason: 'atomic_unsupported' },
          });
        if (ctx.idempotencyKey.length > MAX_KEY_LENGTH)
          throw new HttpError(
            'bad_input',
            `The Idempotency-Key is too long for a batch (${MAX_KEY_LENGTH} characters at most).`,
          );
        ctx.body.operations.forEach(shapeOf);
        const { dispatch } = get();
        const outcomes = [];
        for (const [index, operation] of ctx.body.operations.entries()) {
          const { method, path } = targetOf(ctx.params.plugin, ctx.params.resource, operation);
          const headers = new Headers({ 'x-request-id': `${ctx.requestId}.${index}` });
          for (const name of FORWARDED) if (ctx.headers[name] !== undefined) headers.set(name, ctx.headers[name]);
          headers.set('idempotency-key', `${ctx.idempotencyKey}:${index}`);
          if (operation.body !== undefined) headers.set('content-type', 'application/json');
          const request = new Request(`http://localhost${path}`, {
            method,
            headers,
            ...(operation.body === undefined ? {} : { body: JSON.stringify(operation.body) }),
          });
          const response = await dispatch(request, { incoming: { socket: { remoteAddress: ctx.ip } } });
          outcomes.push(await outcomeOf(response));
        }
        const summary = summarizeBulk({ operations: ctx.body.operations, atomic: false }, outcomes);
        return { status: summary.http_status, body: summary.body };
      },
    }),
  ];
}

export const routes = createBulkRoutes(() => {
  throw new Error('the batch route is not bound to the kernel');
});
