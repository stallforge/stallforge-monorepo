// Defaults that only make sense inside the image: the data folder is the volume and the server listens on all interfaces.
// Names come from the one prefix helper. A variable that is set is never changed, and no secret is ever given a default.
import { envName } from '../config/index.mjs';

export const CONTAINER_DEFAULTS = Object.freeze([
  ['DATA_DIR', '/data'],
  ['HOST', '0.0.0.0'],
  ['PORT', '8080'],
]);

export function applyContainerDefaults(env = process.env) {
  const out = { ...env };
  for (const [suffix, value] of CONTAINER_DEFAULTS) {
    const name = envName(suffix);
    if (out[name] === undefined || out[name] === '') out[name] = value;
  }
  return out;
}
