// Outbound fetch for registry files: https only, public addresses, no redirects, size and time caps.
import dns from 'node:dns/promises';
import { isBlockedAddress, isBlockedHostName } from '#contracts/src/net/blocked-address.mjs';
import { pinnedRequest } from '../host/pinned-request.mjs';

export class RegistryFetchError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'RegistryFetchError';
    this.code = code;
  }
}

/**
 * @param {{
 *   resolve?: (host: string) => Promise<Array<{ address: string, family: number }>>,
 *   request?: typeof pinnedRequest,
 *   proxy?: null | ((args: { url: URL, address: { address: string, family: number } }) => Promise<{ address: string, family: number }>),
 *   outboundProxy?: null | { agentFor: (args: { address: string, port?: number }) => Promise<unknown> },
 * }} [options]
 */
export function createGuardedFetch({
  resolve = (host) => dns.lookup(host, { all: true }),
  request = pinnedRequest,
  proxy = null,
  outboundProxy = null,
} = {}) {
  return async function fetchBytes({ url, maxBytes, timeoutMs }) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new RegistryFetchError('https_only', 'a registry address must be a plain https address');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new RegistryFetchError('https_only', 'a registry address must be a plain https address');
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (isBlockedHostName(host) || isBlockedAddress(host)) {
      throw new RegistryFetchError('address_denied', 'the registry host is not a public address');
    }
    let found;
    try {
      found = await resolve(host);
    } catch {
      throw new RegistryFetchError('failed', 'the registry host could not be resolved');
    }
    if (!Array.isArray(found) || found.length === 0 || found.some((entry) => isBlockedAddress(entry.address))) {
      throw new RegistryFetchError('address_denied', 'the registry host resolves to a private address');
    }
    const target = proxy ? await proxy({ url: parsed, address: found[0] }) : found[0];
    const agent = outboundProxy
      ? await outboundProxy.agentFor({ address: target.address, port: Number(parsed.port || 443) })
      : null;
    let answer;
    try {
      answer = await request({
        url: parsed,
        address: target.address,
        family: target.family,
        method: 'GET',
        headers: { accept: '*/*' },
        timeoutMs,
        maxBytes,
        agent,
      });
    } catch (error) {
      const code = /** @type {{ code?: string }} */ (error)?.code;
      if (code === 'payload_too_large') throw new RegistryFetchError('too_large', 'the registry response is too large');
      if (code === 'network_timeout') throw new RegistryFetchError('timeout', 'the registry did not answer in time');
      throw new RegistryFetchError('failed', 'the registry request failed');
    }
    if (answer.status >= 300 && answer.status < 400) {
      throw new RegistryFetchError('redirect', 'a registry must not redirect');
    }
    return answer;
  };
}
