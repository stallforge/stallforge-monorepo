// The one store object the modules hold. The cutover retargets it to another store with a newer generation; calls and
// transactions go to the store that was current when they began. Modules get `store`; only the kernel gets `control`.
import { StoreError } from '../store/errors.mjs';

const MEMBERS = ['exec', 'run', 'get', 'all', 'transaction', 'close'];

function assertStore(candidate) {
  for (const name of MEMBERS) {
    if (typeof candidate?.[name] !== 'function') {
      throw new StoreError('store_misuse', `a store must provide ${name}()`);
    }
  }
  return candidate;
}

/**
 * @param {any} initial
 * @param {{ generation?: number }} [options]
 */
export function createActiveStore(initial, { generation = 1 } = {}) {
  let current = { store: assertStore(initial), generation };
  let inFlight = 0;
  const track = async (target, work) => {
    inFlight += 1;
    try {
      return await work(target);
    } finally {
      inFlight -= 1;
    }
  };
  const delegate =
    (name) =>
    (...args) =>
      track(current.store, (target) => target[name](...args));
  const store = Object.freeze({
    get kind() {
      return current.store.kind;
    },
    get path() {
      return current.store.path;
    },
    get info() {
      return current.store.info;
    },
    get hookFailures() {
      return current.store.hookFailures;
    },
    get generation() {
      return current.generation;
    },
    exec: delegate('exec'),
    run: delegate('run'),
    get: delegate('get'),
    all: delegate('all'),
    transaction: delegate('transaction'),
    close: () => current.store.close(),
  });
  const control = Object.freeze({
    current: () => ({ generation: current.generation, kind: current.store.kind }),
    inFlight: () => inFlight,
    /** @param {any} next @param {{ generation: number }} change */
    retarget(next, { generation: newer }) {
      if (!Number.isInteger(newer) || newer <= current.generation) {
        throw new StoreError(
          'store_generation_stale',
          `generation ${String(newer)} is not newer than the current generation ${current.generation}`,
        );
      }
      assertStore(next);
      const previous = current.store;
      current = { store: next, generation: newer };
      return { previous, generation: newer };
    },
  });
  return { store, control };
}
