// The feature registry: the features declared by plugins that are active right now.
export function createFeatureRegistry({ loader }) {
  const core = loader.core;
  function byFeature() {
    const found = new Map();
    for (const plugin of core.list()) {
      if (plugin.state !== 'active') continue;
      for (const feature of core.manifestOf(plugin.name)?.features ?? []) {
        if (!found.has(feature)) found.set(feature, []);
        found.get(feature).push(plugin.name);
      }
    }
    return found;
  }
  return {
    list: () => ({
      features: [...byFeature()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, plugins]) => ({ name, plugins: plugins.sort() })),
    }),
    has: (feature) => byFeature().has(feature),
  };
}
