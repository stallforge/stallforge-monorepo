// Outbound http for plugins: only declared domains over https (loopback http only when a test kernel allows it), never a
// private address, redirects are not followed, time and size are capped, secrets are substituted by the host and redacted
// from the answer. A plugin never sees a secret value.
import dns from 'node:dns/promises';
import net from 'node:net';
import { bad, HostError } from './errors.mjs';
import { checkShape, findShapeProblem, integerAmountsAsText } from './shape.mjs';

const MAX_BODY_BYTES = 1024 * 1024;
const PLACEHOLDER = /\{\{secret\.([a-z][a-z0-9_]*)\}\}/g;

export function isPrivateAddress(address) {
  const kind = net.isIP(address);
  if (kind === 4) {
    const [a, b] = address.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (kind === 6) {
    const text = address.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (mapped !== null) return isPrivateAddress(mapped[1]);
    return text === '::' || text === '::1' || /^f[cd]/.test(text) || /^fe[89ab]/.test(text) || text.startsWith('ff');
  }
  return false;
}
const isPrivateName = (host) =>
  host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal');

async function readLimited(response, limit) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new HostError('payload_too_large', 'the response body is too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function createNetworkArea({
  manifestOf,
  secrets,
  allowLoopback = false,
  fetchImpl = (...args) => fetch(...args),
  resolve = (host) => dns.lookup(host, { all: true }),
}) {
  async function substitute(plugin, text) {
    let out = text;
    for (const key of new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1])))
      out = out.split(`{{secret.${key}}}`).join(await secrets.value(plugin, key));
    return out;
  }
  return {
    async call(plugin, _method, args) {
      const [url, init = {}] = args;
      if (typeof url !== 'string') throw bad('url must be a string', 'bad_url');
      let target;
      try {
        target = new URL(url);
      } catch {
        throw bad('url is not valid', 'bad_url');
      }
      if (target.protocol !== 'https:' && !(allowLoopback && target.protocol === 'http:'))
        throw bad('only https urls are allowed', 'bad_url');
      const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (!(manifestOf(plugin)?.network?.domains ?? []).includes(host))
        throw new HostError('network_domain_denied', `domain ${host} is not declared`, { domain: host });
      if (!allowLoopback) {
        if (isPrivateName(host) || isPrivateAddress(host))
          throw new HostError('network_address_denied', `address ${host} is private`, { domain: host });
        if (net.isIP(host) === 0) {
          let found;
          try {
            found = await resolve(host);
          } catch {
            throw new HostError('network_failed', 'the address could not be resolved');
          }
          if (found.some((item) => isPrivateAddress(item.address)))
            throw new HostError('network_address_denied', `domain ${host} resolves to a private address`, {
              domain: host,
            });
        }
      }
      if (init === null || typeof init !== 'object') throw bad('init must be an object', 'bad_shape');
      const timeoutMs = init.timeout_ms ?? 10_000;
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000)
        throw bad('timeout_ms must be 1 to 30000', 'bad_timeout');
      if (init.response !== undefined && init.response !== 'text' && init.response !== 'json')
        throw bad('response must be text or json', 'bad_response');
      const method = init.method ?? 'GET';
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw bad('method is not allowed', 'bad_method');
      const headers = {};
      for (const [name, value] of Object.entries(init.headers ?? {})) {
        if (typeof value !== 'string') throw bad('header values must be strings', 'bad_header');
        headers[name] = await substitute(plugin, value);
      }
      if (init.body !== undefined && typeof init.body !== 'string') throw bad('body must be a string', 'bad_body');
      if (init.body !== undefined) {
        let sent;
        try {
          sent = JSON.parse(init.body);
        } catch {
          sent = undefined;
        }
        if (sent !== undefined) {
          const integerHost = manifestOf(plugin)?.network?.integer_amount_host;
          checkShape(integerHost === host ? integerAmountsAsText(sent) : sent);
        }
      }
      const body = init.body === undefined ? undefined : await substitute(plugin, init.body);
      let response;
      let bytes;
      try {
        response = await fetchImpl(target, {
          method,
          headers,
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        bytes = await readLimited(response, MAX_BODY_BYTES);
      } catch (error) {
        if (error instanceof HostError) throw error;
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
          throw new HostError('network_timeout', `no answer within ${timeoutMs} ms`);
        throw new HostError('network_failed', 'the outbound call failed');
      }
      const known = await secrets.all(plugin);
      const redact = (text) => known.reduce((acc, secret) => acc.split(secret).join('[redacted]'), text);
      const outHeaders = {};
      response.headers.forEach((value, key) => {
        outHeaders[key.toLowerCase()] = redact(value);
      });
      const bodyText = redact(bytes.toString('utf8'));
      const result = { status: response.status, headers: outHeaders, body_text: bodyText };
      if (init.response === 'json') {
        let parsed;
        try {
          parsed = bodyText === '' ? null : JSON.parse(bodyText);
        } catch {
          throw new HostError('bad_response_json', 'the response body is not JSON');
        }
        const found = findShapeProblem(parsed);
        if (found !== null) {
          throw new HostError(
            'bad_response_json',
            `${found.message}; read this answer with response "text" and convert it yourself`,
            { reason: found.reason, path: found.path },
          );
        }
        result.json = parsed;
      }
      return result;
    },
  };
}
