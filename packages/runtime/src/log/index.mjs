// One JSON object per line on standard output. The hosting platform keeps the lines.
import { redact } from './redact.mjs';

export { REDACTED, redact, reveal, SENSITIVE_KEY } from './redact.mjs';

const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40 });
const RESERVED = new Set(['time', 'level', 'msg']);

export function createLogger({
  write = (line) => process.stdout.write(line),
  level = 'info',
  now = () => new Date(),
  base = {},
} = {}) {
  if (!Object.hasOwn(LEVELS, level)) throw new RangeError(`unknown log level "${level}"`);
  const threshold = LEVELS[level];
  const baseFields = redact(base);
  const emit = (name, message, fields) => {
    if (LEVELS[name] < threshold) return;
    const entry = { time: now().toISOString(), level: name, msg: String(message).slice(0, 2000) };
    const extra = { ...baseFields, ...redact(fields ?? {}) };
    for (const [key, value] of Object.entries(extra)) entry[RESERVED.has(key) ? `field_${key}` : key] = value;
    let line;
    try {
      line = JSON.stringify(entry);
    } catch {
      line = JSON.stringify({ time: entry.time, level: 'error', msg: 'a log entry could not be serialized' });
    }
    try {
      write(`${line}\n`);
    } catch {
      // A closed output must never crash the caller.
    }
  };
  return {
    level,
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
    child: (fields) => createLogger({ write, level, now, base: { ...base, ...fields } }),
  };
}
