import pkg from '../package.json' with { type: 'json' };

export function cliVersion() {
  return pkg.version;
}

export { checkPlugin } from './lib/check.mjs';
export { readManifest } from './lib/inspect.mjs';
export { run } from './main.mjs';
