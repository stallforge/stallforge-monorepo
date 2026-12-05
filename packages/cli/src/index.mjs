import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

export function cliVersion() {
  return pkg.version;
}
