import { TEMPLATE_PACKAGE } from './names.mjs';

// The template package is a dependency; its folder is found with import.meta.resolve, never by a relative path.
export async function loadTemplates() {
  return import(import.meta.resolve(TEMPLATE_PACKAGE));
}
