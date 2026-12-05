// One JSON object per line on stdout. Values under sensitive keys, and credential-looking values, never leave.
const SENSITIVE_KEY =
  /secret|token|password|passwd|authorization|cookie|api[-_]?key|credential|private[-_]?key|master[-_]?key|signature/i;
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const REVEALED = Symbol('revealed');

// Marks one value that must pass the key filter, for example the one-time setup code printed at first start.
export const revealed = (value) => Object.freeze({ [REVEALED]: true, value });
const text = (s) =>
  /^(?:Bearer|Basic)\s+\S+/i.test(s) ? '[redacted]' : s.length > 2000 ? `${s.slice(0, 2000)}...` : s;

export function redact(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return text(value);
  if (typeof value !== 'object') return '[unserializable]';
  if (value[REVEALED] === true) return redact(value.value, depth + 1, seen);
  if (seen.has(value)) return '[circular]';
  if (depth >= 6) return '[truncated]';
  seen.add(value);
  if (value instanceof Error)
    return {
      name: value.name,
      message: text(String(value.message)),
      ...(typeof value.code === 'string' ? { code: value.code } : {}),
    };
  if (ArrayBuffer.isView(value)) return `[binary ${value.byteLength} bytes]`;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redact(item, depth + 1, seen));
  const out = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    const passes = item !== null && typeof item === 'object' && item[REVEALED] === true;
    out[key] = SENSITIVE_KEY.test(key) && !passes ? '[redacted]' : redact(item, depth + 1, seen);
  }
  return out;
}

export const silentLogger = Object.freeze({ debug() {}, info() {}, warn() {}, error() {}, child: () => silentLogger });

export function createLogger({
  write = (line) => process.stdout.write(line),
  now = () => new Date(),
  level = 'info',
  base = {},
} = {}) {
  if (LEVELS[level] === undefined) throw new TypeError(`unknown log level: ${String(level)}`);
  const emit = (name, event, fields = {}) => {
    if (LEVELS[name] < LEVELS[level]) return;
    const head = { time: now().toISOString(), level: name, event };
    let line;
    try {
      line = JSON.stringify({ ...head, ...redact({ ...base, ...fields }), ...head });
    } catch {
      line = JSON.stringify({ ...head, level: 'error', event: 'log_serialize_failed' });
    }
    try {
      write(`${line}\n`);
    } catch {
      // A closed stdout must not crash the process.
    }
  };
  return {
    debug: (e, f) => emit('debug', e, f),
    info: (e, f) => emit('info', e, f),
    warn: (e, f) => emit('warn', e, f),
    error: (e, f) => emit('error', e, f),
    child: (fields) => createLogger({ write, now, level, base: { ...base, ...fields } }),
  };
}
