// Deployment exposure checks for the doctor command and the admin doctor route.
// Outside access is injectable so tests never open the network by accident.
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import { isBlockedAddress } from '#contracts/src/net/blocked-address.mjs';

const line = (id, status, message) => ({ id, status, message });
const GUIDE = 'See the Secure deployment guide.';
const LEAKY_HEADERS = Object.freeze([
  'x-powered-by',
  'x-served-by',
  'x-backend',
  'x-backend-server',
  'x-upstream',
  'x-origin-server',
  'x-server',
  'x-runtime',
  'x-instance-id',
]);

export function localAddresses(interfaces = os.networkInterfaces) {
  return new Set(
    Object.values(interfaces())
      .flat()
      .filter((item) => item && !item.internal)
      .map((item) => item.address),
  );
}

/** The header names of an answer that point at the origin server; pure, so tests need no network. */
export function findHeaderLeaks(headers, { addresses = new Set(), hostname = '' } = {}) {
  const found = [];
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    const value = String(rawValue);
    if (LEAKY_HEADERS.includes(name)) found.push(name);
    else if (name === 'server' && (/\d+\.\d+/.test(value) || /node|hono|express|undici/i.test(value))) {
      found.push(name);
    } else if (
      [...addresses].some((address) => value.includes(address)) ||
      (hostname.length >= 3 && value.toLowerCase().includes(hostname.toLowerCase()))
    ) {
      found.push(name);
    }
  }
  return [...new Set(found)];
}

export function broadTrustedRanges(list) {
  return list.filter((entry) => {
    const [address, bits] = entry.split('/');
    if (bits === undefined) return false;
    return net.isIPv4(address) ? Number(bits) < 16 : Number(bits) < 32;
  });
}

function tcpProbe(address, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address, port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.setTimeout(timeoutMs);
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function headProbe(url) {
  const answer = await fetch(new URL('/health/live', url).href, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(3000),
  });
  const headers = {};
  answer.headers.forEach((value, name) => {
    headers[name] = value;
  });
  return headers;
}

function trustedProxiesRow(list) {
  if (!Array.isArray(list) || list.length === 0) {
    return line(
      'deployment_trusted_proxies',
      'ok',
      'no trusted proxy list is set; the server uses the socket address as the client address',
    );
  }
  const broad = broadTrustedRanges(list);
  if (broad.length === 0) {
    return line('deployment_trusted_proxies', 'ok', 'trusted proxy ranges are narrow enough for a proxy');
  }
  return line(
    'deployment_trusted_proxies',
    'warn',
    `trusted proxy range ${broad.join(', ')} is wider than a proxy would need; limit the list to the proxy ranges. ${GUIDE}`,
  );
}

function bindAddressRow(config) {
  const host = config.host ?? '';
  const list = config.trustedProxies ?? [];
  const publicUrl = config.publicUrl;
  if ((host === '0.0.0.0' || host === '::') && publicUrl && list.length === 0) {
    return line(
      'deployment_bind_address',
      'warn',
      'the process listens on every interface with a public URL and no trusted proxy list; bind to the loopback address or set the trusted proxy ranges. ' +
        GUIDE,
    );
  }
  return line('deployment_bind_address', 'ok', 'the listen address and trusted proxy list look consistent');
}

async function probePublicTargets(config, { resolve, connect }) {
  if (!config.publicUrl) {
    return { skip: 'no public address is set, so there is nothing to probe' };
  }
  let url;
  try {
    url = new URL(config.publicUrl);
  } catch {
    return { skip: 'no public address is set, so there is nothing to probe' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) !== 0 && isBlockedAddress(host)) {
    return { skip: 'the public address is private or loopback, so there is nothing to probe' };
  }
  let found;
  try {
    found = await resolve(host);
  } catch {
    return { skip: 'the public address could not be resolved' };
  }
  const entries = (Array.isArray(found) ? found : [found])
    .filter((entry) => entry?.address && !isBlockedAddress(entry.address))
    .slice(0, 4);
  if (entries.length === 0) {
    return { skip: 'the public address resolves only to private or loopback ranges' };
  }
  const port = config.port ?? 3000;
  const open = [];
  for (const entry of entries) {
    if (await connect(entry.address, port)) open.push(entry.address);
  }
  return { url, host, entries, open, port };
}

async function directTrafficRow(locals, probe) {
  if (probe.skip) return line('deployment_direct_traffic', 'skip', probe.skip);
  const localHits = probe.entries.filter((entry) => locals.has(entry.address)).map((entry) => entry.address);
  if (localHits.length > 0) {
    return line(
      'deployment_direct_traffic',
      'warn',
      `the domain points at an interface of this machine (${localHits.join(', ')}); use an outbound-only tunnel or put a proxy in front and close the firewall. ${GUIDE}`,
    );
  }
  if (probe.open.length > 0) {
    return line(
      'deployment_direct_traffic',
      'warn',
      `the public address answers direct traffic on the origin port ${probe.port} at ${probe.open.join(', ')}; limit the origin to the proxy ranges or use an outbound-only tunnel. ${GUIDE}`,
    );
  }
  return line('deployment_direct_traffic', 'ok', 'the public address does not answer on the origin port');
}

async function serverHeaderRow(probe, { addresses, hostname, fetchHeaders }) {
  if (probe.skip) return line('deployment_server_header', 'skip', probe.skip);
  let headers;
  try {
    headers = await fetchHeaders(probe.url.href);
  } catch {
    return line('deployment_server_header', 'skip', 'the public address could not be reached for a header check');
  }
  const leaks = findHeaderLeaks(headers, { addresses, hostname });
  if (leaks.length > 0) {
    return line(
      'deployment_server_header',
      'warn',
      `response headers name the server (${leaks.join(', ')}); remove them at the proxy or the server. ${GUIDE}`,
    );
  }
  return line('deployment_server_header', 'ok', 'the public address does not carry a header that names the server');
}

async function outboundProxyRow(outboundProxy, connect) {
  if (!outboundProxy) {
    return line('deployment_outbound_proxy', 'skip', 'checked by the running server');
  }
  let described;
  try {
    described = await outboundProxy.describe();
  } catch {
    return line(
      'deployment_outbound_proxy',
      'warn',
      `the outbound proxy setting could not be read; fix the setting or clear it. ${GUIDE}`,
    );
  }
  if (!described.configured) {
    return line('deployment_outbound_proxy', 'ok', 'outbound proxy is not set');
  }
  const reachable = await connect(described.host, described.port);
  if (!reachable) {
    return line(
      'deployment_outbound_proxy',
      'warn',
      `outbound proxy ${described.host}:${described.port} refuses a connection; fix the proxy or clear the setting. ${GUIDE}`,
    );
  }
  return line('deployment_outbound_proxy', 'ok', `outbound proxy is set at ${described.host}:${described.port}`);
}

function envProxyRow(env) {
  const options = String(env.NODE_OPTIONS ?? '');
  if (env.NODE_USE_ENV_PROXY === '1' || options.includes('--use-env-proxy')) {
    return line(
      'deployment_env_proxy',
      'warn',
      `a Node environment proxy switch would route fetch calls around the outbound proxy setting; turn NODE_USE_ENV_PROXY and --use-env-proxy off. ${GUIDE}`,
    );
  }
  return line('deployment_env_proxy', 'ok', 'no Node environment proxy switch is set');
}

export async function checkDeployment(
  config,
  {
    resolve = (host) => dns.lookup(host, { all: true }),
    connect = tcpProbe,
    interfaces = os.networkInterfaces,
    hostname = os.hostname(),
    fetchHeaders = headProbe,
    outboundProxy = null,
    env = {},
  } = {},
) {
  const rows = [trustedProxiesRow(config.trustedProxies ?? [])];
  rows.push(bindAddressRow(config));
  const locals = localAddresses(interfaces);
  const probe = await probePublicTargets(config, { resolve, connect });
  rows.push(await directTrafficRow(locals, probe));
  rows.push(await serverHeaderRow(probe, { addresses: locals, hostname, fetchHeaders }));
  rows.push(await outboundProxyRow(outboundProxy, connect));
  rows.push(envProxyRow(env));
  return rows;
}
