import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { createLogger } from '../../src/obs/log.mjs';

export const superuser = { id: 'su-1', type: 'staff', superuser: true };
const TABLE = new Map([
  ['Bearer su', superuser],
  ['Bearer staff', { id: 'staff-1', type: 'staff' }],
  ['Bearer reader', { id: 'staff-2', type: 'staff', grants: ['system:read'] }],
]);
export const bearerAuthenticate = async ({ headers }) => TABLE.get(headers.authorization) ?? null;
export const as = (name) => ({ authorization: `Bearer ${name}` });

export function capture() {
  const lines = [];
  return {
    lines,
    logger: createLogger({ write: (l) => lines.push(l), level: 'debug' }),
    records: () => lines.map((l) => JSON.parse(l)),
  };
}

export function makeLayer(routes, options = {}) {
  const log = capture();
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    authenticate: bearerAuthenticate,
    logger: log.logger,
    ...options,
  });
  layer.register(...routes);
  return { layer, log };
}

export async function call(layer, method, path, { headers = {}, body, rawBody, duplex = false } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined)
    Object.assign(init, { body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
  if (rawBody !== undefined) Object.assign(init, { body: rawBody, ...(duplex ? { duplex: 'half' } : {}) });
  const response = await layer.fetch(new Request(`http://localhost${path}`, init));
  const text = await response.text();
  const json = text && (response.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : null;
  return { status: response.status, headers: response.headers, text, json };
}
