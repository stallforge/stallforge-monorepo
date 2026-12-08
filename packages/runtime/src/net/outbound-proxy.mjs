// Optional outbound CONNECT tunnel for registry fetches and plugin network calls.
// The address comes from the settings table only; nothing in the environment sets, changes or disables it.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export const PROXY_SETTING_KEY = 'network.outbound_proxy';

export class OutboundProxyError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'OutboundProxyError';
    this.code = code;
  }
}

/** '' means off. Anything else must be a plain http or https address with an explicit port and no credentials, path or query. */
export function parseProxyAddress(value) {
  if (value === '' || value == null) return null;
  if (typeof value !== 'string' || value.length > 200) {
    throw new OutboundProxyError('proxy_invalid', 'the proxy address is too long');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new OutboundProxyError('proxy_invalid', 'the proxy address is not a valid address');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new OutboundProxyError('proxy_invalid', 'the proxy address must start with http:// or https://');
  }
  if (url.username !== '' || url.password !== '') {
    throw new OutboundProxyError('proxy_invalid', 'the proxy address must not carry credentials');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new OutboundProxyError('proxy_invalid', 'the proxy address must be only a host and a port');
  }
  if (url.port === '') {
    throw new OutboundProxyError('proxy_invalid', 'the proxy address needs a port');
  }
  return Object.freeze({
    protocol: url.protocol,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port),
  });
}

const authority = (host, port) => `${host.includes(':') ? `[${host}]` : host}:${port}`;

/** An https agent whose connections go through a CONNECT tunnel to the checked address; TLS runs end to end with the original name. */
export function createTunnelAgent({ proxy, target, connectTimeoutMs = 10_000, tlsConnect = tls.connect }) {
  const agent = new https.Agent({ keepAlive: false });
  agent.createConnection = (options, callback) => {
    const request = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority(target.address, target.port),
      headers: { host: authority(target.address, target.port) },
      timeout: connectTimeoutMs,
      ...(proxy.protocol === 'https:'
        ? {
            createConnection: () => tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host }),
          }
        : {}),
    });
    request.once('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        callback(new OutboundProxyError('proxy_refused', 'the proxy refused the tunnel'));
        return;
      }
      callback(null, tlsConnect({ socket, servername: options.servername }));
    });
    request.once('timeout', () =>
      request.destroy(new OutboundProxyError('proxy_timeout', 'the proxy did not answer in time')),
    );
    request.once('error', (error) => callback(error));
    request.end();
  };
  return agent;
}

/** Reads the setting at most every cacheMs. A value that is set but unreadable or invalid fails closed; nothing falls back to a direct connection. */
export function createOutboundProxy({
  read,
  clock = () => Date.now(),
  cacheMs = 5_000,
  makeAgent = createTunnelAgent,
}) {
  let cached = null;
  async function current() {
    const now = clock();
    if (cached !== null && now - cached.at < cacheMs) return cached.proxy;
    let proxy;
    try {
      proxy = parseProxyAddress(await read());
    } catch (error) {
      if (cached !== null && !(error instanceof OutboundProxyError)) return cached.proxy;
      throw error instanceof OutboundProxyError
        ? error
        : new OutboundProxyError('proxy_unreadable', 'the outbound proxy setting could not be read');
    }
    cached = { at: now, proxy };
    return proxy;
  }
  return {
    current,
    async agentFor({ address, port = 443 }) {
      const proxy = await current();
      return proxy === null ? null : makeAgent({ proxy, target: { address, port } });
    },
    async describe() {
      const proxy = await current();
      return proxy === null
        ? { configured: false }
        : { configured: true, host: proxy.host, port: proxy.port, protocol: proxy.protocol };
    },
  };
}
