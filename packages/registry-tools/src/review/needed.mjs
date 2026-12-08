// Decide when a release needs a human review before it can be listed.
import { parseRange, parseVersion } from '#contracts/src/manifest/sdk-range.mjs';

export const SENSITIVE = Object.freeze({
  types: Object.freeze([
    'payment',
    'shipping',
    'tax',
    'order',
    'orders',
    'customer',
    'customers',
    'cart',
    'checkout',
    'invoice',
    'discount',
  ]),
  capabilities: Object.freeze(['sessions:customer']),
});

const TIGHT_OPS = new Set(['^', '~', '=']);

/**
 * @param {string[]} now
 * @param {string[]} before
 * @returns {string[]}
 */
const added = (now, before) => now.filter((item) => !before.includes(item));

/**
 * @param {{ payment_origins?: { script?: string[], frame?: string[], connect?: string[] } } | null | undefined} entry
 * @returns {string[]}
 */
export function paymentOriginList(entry) {
  const origins = entry?.payment_origins;
  if (!origins || typeof origins !== 'object') return [];
  return ['script', 'frame', 'connect'].flatMap((key) => {
    const list = /** @type {Record<string, unknown>} */ (origins)[key];
    return Array.isArray(list) ? list.map(String) : [];
  });
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemver(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/**
 * @param {string} before
 * @param {string} after
 * @returns {boolean}
 */
export function rangeWidened(before, after) {
  const previous = parseRange(before);
  const next = parseRange(after);
  const order =
    next.version[0] - previous.version[0] ||
    next.version[1] - previous.version[1] ||
    next.version[2] - previous.version[2];
  if (order < 0) return true;
  if (TIGHT_OPS.has(previous.op) && next.op === '>=') return true;
  return false;
}

/**
 * @param {{ plugins?: { name: string, version: string }[] } | null | undefined} previousIndex
 * @param {string} name
 * @returns {object | null}
 */
export function findPreviousEntry(previousIndex, name) {
  const plugins = previousIndex?.plugins;
  if (!Array.isArray(plugins) || plugins.length === 0) return null;
  const same = plugins.filter((plugin) => plugin.name === name);
  if (same.length === 0) return null;
  let best = same[0];
  for (let i = 1; i < same.length; i += 1) {
    if (compareSemver(same[i].version, best.version) > 0) best = same[i];
  }
  return best;
}

/**
 * @param {{
 *   entry: {
 *     type?: string,
 *     capabilities?: string[],
 *     network_domains?: string[],
 *     payment_origins?: { script?: string[], frame?: string[], connect?: string[] },
 *     dependencies?: { plugin: string, range: string }[],
 *   },
 *   previous: {
 *     capabilities?: string[],
 *     network_domains?: string[],
 *     payment_origins?: { script?: string[], frame?: string[], connect?: string[] },
 *     dependencies?: { plugin: string, range: string }[],
 *   } | null,
 * }} input
 * @returns {{
 *   required: boolean,
 *   sensitive: boolean,
 *   reasons: (
 *     | 'first_listing'
 *     | 'capabilities_added'
 *     | 'network_domains_added'
 *     | 'payment_origins_added'
 *     | 'dependencies_added'
 *     | 'dependency_range_widened'
 *     | 'sensitive_plugin'
 *   )[],
 * }}
 */
export function reviewNeeded({ entry, previous }) {
  /** @type {(
   *     | 'first_listing'
   *     | 'capabilities_added'
   *     | 'network_domains_added'
   *     | 'payment_origins_added'
   *     | 'dependencies_added'
   *     | 'dependency_range_widened'
   *     | 'sensitive_plugin'
   *   )[]} */
  const reasons = [];
  const caps = entry.capabilities ?? [];
  const domains = entry.network_domains ?? [];
  const deps = entry.dependencies ?? [];
  const origins = paymentOriginList(entry);

  if (previous === null) {
    reasons.push('first_listing');
  } else {
    const beforeCaps = previous.capabilities ?? [];
    const beforeDomains = previous.network_domains ?? [];
    const beforeDeps = previous.dependencies ?? [];
    const beforeOrigins = paymentOriginList(previous);
    if (added(caps, beforeCaps).length > 0) reasons.push('capabilities_added');
    if (added(domains, beforeDomains).length > 0) reasons.push('network_domains_added');
    if (added(origins, beforeOrigins).length > 0) reasons.push('payment_origins_added');

    const beforeByPlugin = new Map(beforeDeps.map((dep) => [dep.plugin, dep.range]));
    let newDep = false;
    let widened = false;
    for (const dep of deps) {
      const beforeRange = beforeByPlugin.get(dep.plugin);
      if (beforeRange === undefined) {
        newDep = true;
        continue;
      }
      if (rangeWidened(beforeRange, dep.range)) widened = true;
    }
    if (newDep) reasons.push('dependencies_added');
    if (widened) reasons.push('dependency_range_widened');
  }

  const sensitive =
    (typeof entry.type === 'string' && SENSITIVE.types.includes(entry.type)) ||
    caps.some((cap) => SENSITIVE.capabilities.includes(cap)) ||
    origins.length > 0;
  if (sensitive) reasons.push('sensitive_plugin');

  return { required: reasons.length > 0, sensitive, reasons };
}

/** @type {Record<string, string>} */
export const REASON_WORDS = Object.freeze({
  first_listing: 'first listing',
  capabilities_added: 'capabilities added',
  network_domains_added: 'network domains added',
  payment_origins_added: 'payment origins added',
  dependencies_added: 'dependencies added',
  dependency_range_widened: 'dependency range widened',
  sensitive_plugin: 'sensitive plugin',
});

/**
 * @param {string[]} reasons
 * @returns {string}
 */
export function formatReasons(reasons) {
  return reasons.map((reason) => REASON_WORDS[reason] ?? reason).join(', ');
}
