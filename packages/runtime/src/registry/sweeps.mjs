// Ordered post-refresh sweep steps. Later changes add one module each; assembly stays the same.

/**
 * @param {() => object} getContext lazy admin-services bag (store, audit, loader, activation, installs, registry, ...)
 * @returns {Array<{ name: string, run: () => Promise<any> }>}
 */
export function createSweeps(getContext) {
  return [
    {
      name: 'refreshSummary',
      async run() {
        const ctx = getContext();
        const listed = await ctx.registry.list();
        return {
          registries: listed.registries.map((registry) => ({
            id: registry.id,
            enabled: registry.enabled,
            status: registry.state?.status ?? null,
          })),
        };
      },
    },
  ];
}
