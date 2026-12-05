// Degraded setup mode: the active PostgreSQL database is unreachable. Only health, status and recover answer.
import { createServer } from 'node:http';
import { createRateLimiter } from '../auth/rate-limit.mjs';
import { hashToken, randomToken, tokenMatches } from '../crypto/tokens.mjs';
import { createBootCall } from '../database/boot-call.mjs';
import { validateConnectionInput } from '../database/tls-policy.mjs';
import { HttpError } from '../http/errors.mjs';
import { openConnection, replaceActive, sealConnection } from '../store/boot-connection.mjs';
import { nowIso } from '../store/normalize.mjs';
import { KernelError } from './errors.mjs';

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {object} body
 * @param {Record<string, string>} [headers]
 */
function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

/**
 * @param {{
 *   host?: string,
 *   port?: number,
 *   logger: any,
 *   anchor: any,
 *   keyring: any,
 *   imageDir: string | null,
 *   imagePins?: Map<string, string> | null,
 *   plugin?: string,
 *   clock?: () => Date,
 * }} options
 */
export function createDegradedKernel(options) {
  const {
    host = '127.0.0.1',
    port = 0,
    logger,
    anchor,
    keyring,
    imageDir,
    imagePins = null,
    plugin = 'database-postgres',
    clock = () => new Date(),
  } = options;
  /** @type {import('node:http').Server | null} */
  let server = null;
  /** @type {{ host: string, port: number } | null} */
  let address = null;
  /** @type {string | null} */
  let tokenPlain = null;
  /** @type {((value: { action: string }) => void) | null} */
  let resolveRecovered = null;
  const recovered = new Promise((resolve) => {
    resolveRecovered = resolve;
  });
  const limiter = createRateLimiter({ max: 10, windowMs: 900_000, clock: () => clock().getTime() });

  async function storeToken(token) {
    await anchor.transaction(async (tx) => {
      await tx.run('DELETE FROM boot_recovery WHERE id = 1', []);
      await tx.run('INSERT INTO boot_recovery (id, token_hash, created_at) VALUES (1, ?, ?)', [
        hashToken(token),
        nowIso(clock()),
      ]);
    });
  }

  async function clearToken() {
    await anchor.transaction(async (tx) => {
      await tx.run('DELETE FROM boot_recovery WHERE id = 1', []);
    });
  }

  async function tokenOk(candidate) {
    const row = await anchor.get('SELECT token_hash FROM boot_recovery WHERE id = 1', []);
    return row !== null && tokenMatches(candidate, row.token_hash);
  }

  async function handleRecover(body) {
    const hit = limiter.hit('recover');
    if (!hit.allowed) throw new HttpError('rate_limited', 'Too many recovery attempts; wait and try again.');
    if (!(await tokenOk(body?.token))) throw new HttpError('forbidden', 'The recovery token is not valid.');
    const action = body?.action;
    if (action !== 'retry' && action !== 'replace') {
      throw new HttpError('bad_input', 'action must be retry or replace', { details: { field: 'action' } });
    }
    if (imageDir === null) throw new HttpError('precondition_failed', 'no database image is available');
    const boot = await createBootCall({ imageDir, pins: imagePins, plugin });
    try {
      if (action === 'retry') {
        const row = await anchor.get('SELECT plugin, sealed FROM boot_connection WHERE slot = ?', ['active']);
        if (row === null) throw new HttpError('precondition_failed', 'no active connection is stored');
        const connection = openConnection({ keyring, sealed: row.sealed });
        await boot.call('ping', { connection, role: 'owner' });
      } else {
        const { descriptor } = validateConnectionInput(body);
        await boot.call('test_connection', { connection: descriptor, role: 'owner' });
        const generation = await boot
          .call('query', {
            connection: descriptor,
            role: 'owner',
            sql: 'SELECT generation FROM system_generation WHERE id = 1',
            params: [],
            mode: 'one',
          })
          .catch(() => null);
        const record = await anchor.get('SELECT generation FROM boot_record WHERE id = 1', []);
        if (
          generation?.generation !== undefined &&
          record?.generation !== undefined &&
          Number(generation.generation) < Number(record.generation)
        ) {
          throw new HttpError('precondition_failed', 'the replacement database is older than this volume', {
            details: { reason: 'generation_older' },
          });
        }
        const sealed = sealConnection({ keyring, descriptor });
        await anchor.transaction(async (tx) => {
          await replaceActive(tx, { plugin, sealed, clock });
        });
      }
    } finally {
      await boot.close();
    }
    await clearToken();
    resolveRecovered?.({ action });
    return { ok: true, action };
  }

  async function onRequest(req, res) {
    try {
      const url = new URL(req.url ?? '/', `http://${host}`);
      if (req.method === 'GET' && url.pathname === '/health/live') {
        return json(res, 200, { status: 'live', mode: 'degraded' });
      }
      if (req.method === 'GET' && url.pathname === '/health/ready') {
        return json(res, 503, { status: 'not_ready', reason: 'database_unreachable', mode: 'degraded' });
      }
      if (req.method === 'GET' && url.pathname === '/api/setup/database/status') {
        return json(res, 200, { mode: 'degraded', state: 'degraded', reason: 'database_unreachable' });
      }
      if (req.method === 'POST' && url.pathname === '/setup/recover') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = {};
        try {
          body = raw === '' ? {} : JSON.parse(raw);
        } catch {
          throw new HttpError('bad_input', 'body must be JSON');
        }
        const result = await handleRecover(body);
        return json(res, 200, result);
      }
      return json(res, 404, { error: { code: 'not_found', message: 'No such route.' } });
    } catch (error) {
      const err = error instanceof HttpError ? error : new HttpError('internal_error', 'internal error');
      return json(res, err.status ?? 500, { error: { code: err.code, message: err.message, details: err.details } });
    }
  }

  async function shutdown(_reason = 'requested') {
    if (server !== null) {
      const closing = server;
      server = null;
      await new Promise((resolve) => {
        closing.close(() => resolve(undefined));
      });
    }
    try {
      await anchor.close?.();
    } catch {
      /* ignore */
    }
  }

  return {
    degraded: true,
    recovered,
    get address() {
      return address;
    },
    async start({ listen = true } = {}) {
      tokenPlain = randomToken(32);
      await storeToken(tokenPlain);
      logger.warn('database_unreachable_degraded', {
        recovery_token: tokenPlain,
        note: 'printed once; store only keeps a hash',
      });
      if (listen) {
        server = createServer((req, res) => {
          onRequest(req, res).catch((error) => {
            logger.error('degraded_request_failed', { error });
            json(res, 500, { error: { code: 'internal_error', message: 'internal error' } });
          });
        });
        await new Promise((resolve, reject) => {
          server?.once('error', reject);
          server?.listen(port, host, () => {
            const bound = /** @type {import('node:net').AddressInfo} */ (server?.address());
            address = Object.freeze({ host, port: bound.port });
            resolve(undefined);
          });
        });
      }
      recovered.then(async (result) => {
        await shutdown('recovered');
        return result;
      });
      return recovered;
    },
    shutdown,
  };
}

export function wipedVolumeError() {
  return new KernelError(
    'wiped_volume',
    'the configured database already holds a system generation but this volume has no boot record',
    2,
  );
}
