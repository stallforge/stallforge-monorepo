// Store wrapper that refuses writes while a named write-gate hold is active.
/**
 * @param {any} inner
 * @param {{ gate: { assertWritable: (reason?: string) => void }, reason?: string }} options
 */
export function createGatedStore(inner, { gate, reason = 'cutover' }) {
  const guard = () => gate.assertWritable(reason);
  /** @param {any} tx */
  const wrapTx = (tx) => ({
    /** @param {string} sql */
    exec: async (sql) => {
      guard();
      return tx.exec(sql);
    },
    /**
     * @param {string} sql
     * @param {unknown[]} [params]
     */
    run: async (sql, params) => {
      guard();
      return tx.run(sql, params);
    },
    get: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => tx.get(sql, params),
    all: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => tx.all(sql, params),
    afterCommit: (/** @type {Function} */ fn) => tx.afterCommit?.(fn),
    get inTransaction() {
      return tx.inTransaction;
    },
  });

  return {
    get kind() {
      return inner.kind;
    },
    get path() {
      return inner.path;
    },
    get info() {
      return inner.info;
    },
    get hookFailures() {
      return inner.hookFailures;
    },
    get generation() {
      return inner.generation;
    },
    /** @param {string} sql */
    exec: async (sql) => {
      guard();
      return inner.exec(sql);
    },
    /**
     * @param {string} sql
     * @param {unknown[]} [params]
     */
    run: async (sql, params) => {
      guard();
      return inner.run(sql, params);
    },
    get: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => inner.get(sql, params),
    all: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => inner.all(sql, params),
    afterCommit: (/** @type {Function} */ fn) => inner.afterCommit?.(fn),
    close: () => inner.close(),
    /**
     * @param {(tx: any) => any} fn
     * @param {any} [options]
     */
    transaction: (fn, options) =>
      inner.transaction(async (/** @type {any} */ tx) => {
        // Read-only transactions still go through; the first write on the handle calls guard.
        return fn(wrapTx(tx));
      }, options),
  };
}
