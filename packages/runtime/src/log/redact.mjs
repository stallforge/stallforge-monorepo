// Copies a value for logging or auditing with every sensitive key replaced. Bounded in depth, size and length.
export const REDACTED = '[redacted]';
export const SENSITIVE_KEY =
  /secret|token|password|passwd|authorization|cookie|credential|api[-_]?key|master[-_]?key|signing[-_]?key|private[-_]?key|session[-_]?id|^sid$|owner_url|runtime_url|ca_pem|^connection$/i;
const DEFAULTS = { maxDepth: 6, maxKeys: 100, maxString: 2000 };

class Revealed {
  constructor(value) {
    this.value = value;
  }
}

// Marks one value as safe to print. Only the setup token line may use it.
export function reveal(value) {
  return new Revealed(value);
}

export function redact(value, limits = {}) {
  const { maxDepth, maxKeys, maxString } = { ...DEFAULTS, ...limits };
  const active = new WeakSet();
  const walk = (input, depth) => {
    if (input instanceof Revealed) return walk(input.value, depth);
    if (input === null || input === undefined) return null;
    switch (typeof input) {
      case 'boolean':
        return input;
      case 'number':
        return Number.isFinite(input) ? input : String(input);
      case 'bigint':
        return input.toString();
      case 'string': {
        if (/^(Bearer|Basic)\s+\S+/i.test(input)) return REDACTED;
        return input.length > maxString ? `${input.slice(0, maxString)}...[truncated]` : input;
      }
      case 'function':
      case 'symbol':
        return `[${typeof input}]`;
      default:
    }
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? 'invalid date' : input.toISOString();
    if (input instanceof Error) {
      const out = { name: input.name, message: walk(String(input.message), depth) };
      if (input.code !== undefined) out.code = String(input.code);
      return out;
    }
    if (ArrayBuffer.isView(input)) return `[${input.byteLength} bytes]`;
    if (active.has(input)) return '[circular]';
    if (depth >= maxDepth) return '[depth limit]';
    active.add(input);
    let result;
    if (Array.isArray(input)) {
      result = input.slice(0, maxKeys).map((item) => walk(item, depth + 1));
      if (input.length > maxKeys) result.push(`[${input.length - maxKeys} more]`);
    } else {
      result = Object.create(null);
      const entries = Object.entries(input);
      for (const [key, child] of entries.slice(0, maxKeys)) {
        result[key] = !(child instanceof Revealed) && SENSITIVE_KEY.test(key) ? REDACTED : walk(child, depth + 1);
      }
      if (entries.length > maxKeys) result['[more]'] = entries.length - maxKeys;
    }
    active.delete(input);
    return result;
  };
  return walk(value, 0);
}
