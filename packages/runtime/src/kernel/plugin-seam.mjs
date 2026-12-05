// What the kernel expects from the plugin loader. The loader is built by another plan; until then the kernel runs with the no-op loader below.
// createLoader(context) must return { start({ stage }) -> { states }, stop(), states() -> [{ name, state }], restartRecommended() -> boolean }.
// stop() must be safe when start() failed or never ran.
export const LOADER_METHODS = Object.freeze(['start', 'stop', 'states', 'restartRecommended']);

export function assertLoader(loader) {
  for (const name of LOADER_METHODS) {
    if (typeof loader?.[name] !== 'function') throw new TypeError(`the plugin loader must provide ${name}()`);
  }
  return loader;
}

export function createNoLoader() {
  return {
    async start() {
      return { states: [] };
    },
    async stop() {},
    states: () => [],
    restartRecommended: () => false,
  };
}
