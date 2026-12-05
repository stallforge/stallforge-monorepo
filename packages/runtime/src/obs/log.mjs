// The process has one logger: the one in src/log. This module keeps the names the route layer imports.
export { createLogger, REDACTED, redact, reveal as revealed } from '../log/index.mjs';

/** @type {(message?: string, fields?: object) => void} */
const noop = () => {};

export const silentLogger = Object.freeze({
  level: 'error',
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  child: () => silentLogger,
});
