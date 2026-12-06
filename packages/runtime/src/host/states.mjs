// Read-only state and transition declarations from active plugin manifests.
import { bad, HostError } from './errors.mjs';

const DIMENSION_RE = /^[a-z][a-z0-9_-]{0,40}$/;
const STATE_RE = /^[a-z][a-z0-9_]{0,40}$/;

/**
 * @param {{
 *   bridge: {
 *     list: () => string[],
 *     isActive: (name: string) => boolean,
 *     manifestOf: (name: string) => { states?: Record<string, { add?: string[], transitions?: { from: string, to: string }[] }> } | null,
 *   },
 * }} opts
 */
export function createStatesArea({ bridge }) {
  function collect(dimension) {
    const states = new Set();
    /** @type {{ from: string, to: string }[]} */
    const transitions = [];
    const seen = new Set();
    for (const name of bridge.list()) {
      if (!bridge.isActive(name)) continue;
      const machine = bridge.manifestOf(name)?.states?.[dimension];
      if (!machine) continue;
      for (const state of machine.add ?? []) states.add(state);
      for (const pair of machine.transitions ?? []) {
        const key = `${pair.from}\0${pair.to}`;
        if (seen.has(key)) continue;
        seen.add(key);
        transitions.push({ from: pair.from, to: pair.to });
      }
    }
    transitions.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    return { states: [...states].sort(), transitions };
  }

  return {
    /**
     * @param {string} _plugin
     * @param {string} method
     * @param {unknown[]} args
     */
    async call(_plugin, method, args) {
      if (method === 'list') {
        const dimension = args[0];
        if (typeof dimension !== 'string' || !DIMENSION_RE.test(dimension))
          throw bad('dimension is not a valid name', 'bad_dimension');
        return collect(dimension);
      }
      if (method === 'check') {
        if (args.length !== 1 || args[0] === null || typeof args[0] !== 'object' || Array.isArray(args[0]))
          throw bad('states.check takes one input object', 'bad_shape');
        const { dimension, from, to } = /** @type {Record<string, unknown>} */ (args[0]);
        if (typeof dimension !== 'string' || !DIMENSION_RE.test(dimension))
          throw bad('dimension is not a valid name', 'bad_dimension');
        if (typeof from !== 'string' || !STATE_RE.test(from) || typeof to !== 'string' || !STATE_RE.test(to))
          throw bad('from and to must be valid state names', 'bad_state');
        const { states, transitions } = collect(dimension);
        const known = new Set(states);
        const allowed = [...new Set(transitions.filter((pair) => pair.from === from).map((pair) => pair.to))].sort();
        if (known.has(from) && known.has(to) && transitions.some((pair) => pair.from === from && pair.to === to))
          return { allowed: true };
        throw new HostError('conflict', `transition from ${from} to ${to} is not allowed`, {
          from,
          to,
          allowed,
        });
      }
      throw new HostError('unknown_method', `method states.${method} does not exist`);
    },
  };
}
