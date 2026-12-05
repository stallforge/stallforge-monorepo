import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEMPLATES_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../templates');

export function templatesRoot() {
  return TEMPLATES_ROOT;
}
