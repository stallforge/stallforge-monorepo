import { assertDataBackend } from './backend.mjs';

/** A stable backend object that modules keep while the cutover retargets it. */
export function createActiveBackend(initial) {
  let current = assertDataBackend(initial);
  const declared = new Map();
  const backend = Object.freeze({
    get name() {
      return current.name;
    },
    async declare(plugin, tables) {
      await current.declare(plugin, tables);
      declared.set(plugin, structuredClone(tables));
    },
    execute: (...args) => current.execute(...args),
    rowCount: (...args) => current.rowCount(...args),
    close: () => current.close(),
  });
  const control = Object.freeze({
    current: () => ({ name: current.name }),
    /** Declares every remembered plugin on `next` first; a failure leaves the current backend untouched. */
    async retarget(next, { redeclare = true } = {}) {
      assertDataBackend(next);
      if (redeclare) for (const [plugin, tables] of declared) await next.declare(plugin, tables);
      const previous = current;
      current = next;
      return { previous, redeclared: redeclare ? declared.size : 0 };
    },
  });
  return { backend, control };
}
