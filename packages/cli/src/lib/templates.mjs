// The templates ship inside this package (the template folder, kept equal to its source by tools/sync-template.mjs),
// so an installed copy needs no other package to scaffold a plugin.
export async function loadTemplates() {
  return import(new URL('../../template/src/index.mjs', import.meta.url).href);
}
