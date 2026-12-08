// Shared visibility predicate for settings forms. The admin and the server use the same interpreter.
// Shape matches schemas/ui-schema.schema.json: one operator key per node (equals, in, notEmpty, all, any).

export const PREDICATE_LIMITS = Object.freeze({ depth: 5, nodes: 30 });

const OPERATORS = new Set(['equals', 'in', 'notEmpty', 'all', 'any']);

function isPrimitive(value) {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function notEmpty(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function fail(path, message) {
  throw new TypeError(`${path}: ${message}`);
}

function leafResult(op, body, values, path) {
  if (op === 'equals') {
    if (body === null || typeof body !== 'object' || Array.isArray(body))
      fail(`${path}/equals`, 'equals body must be an object');
    if (typeof body.field !== 'string' || body.field === '') fail(`${path}/equals/field`, 'field is required');
    if (!isPrimitive(body.value) || (typeof body.value === 'number' && !Number.isFinite(body.value))) {
      fail(`${path}/equals`, 'equals value must be a finite primitive');
    }
    return Object.is(values[body.field], body.value);
  }

  if (op === 'in') {
    if (body === null || typeof body !== 'object' || Array.isArray(body))
      fail(`${path}/in`, 'in body must be an object');
    if (typeof body.field !== 'string' || body.field === '') fail(`${path}/in/field`, 'field is required');
    if (!Array.isArray(body.values)) fail(`${path}/in`, 'in values must be an array');
    if (body.values.length < 1 || body.values.length > 50) fail(`${path}/in`, 'in values must have 1 to 50 entries');
    for (let i = 0; i < body.values.length; i += 1) {
      const entry = body.values[i];
      if (!isPrimitive(entry) || (typeof entry === 'number' && !Number.isFinite(entry))) {
        fail(`${path}/in/values/${i}`, 'in entries must be finite primitives');
      }
    }
    const current = values[body.field];
    return body.values.some((entry) => Object.is(entry, current));
  }

  if (op === 'notEmpty') {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      fail(`${path}/notEmpty`, 'notEmpty body must be an object');
    }
    if (typeof body.field !== 'string' || body.field === '') fail(`${path}/notEmpty/field`, 'field is required');
    return notEmpty(values[body.field]);
  }

  return undefined;
}

/**
 * Returns true when the field should be visible for the given values.
 * An undefined or null predicate is visible. Hostile trees throw TypeError with the offending path.
 * Evaluation uses an explicit stack so depth and node caps cannot overflow the call stack.
 */
export function evaluatePredicate(predicate, values) {
  if (predicate === undefined || predicate === null) return true;
  if (values === null || typeof values !== 'object' || Array.isArray(values)) {
    fail('/', 'values must be a plain object');
  }

  // Frame: { node, path, depth, phase: 'enter'|'collect', op?, kids?, next?, acc?, shortCircuit? }
  const stack = [{ node: predicate, path: '', depth: 1, phase: 'enter' }];
  let nodes = 0;
  let last;

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];

    if (frame.phase === 'enter') {
      const { node, path, depth } = frame;
      if (node === null || typeof node !== 'object' || Array.isArray(node)) {
        fail(path || '/', 'predicate must be an object');
      }

      nodes += 1;
      if (nodes > PREDICATE_LIMITS.nodes) fail(path || '/', `nodes over limit (${PREDICATE_LIMITS.nodes})`);
      if (depth > PREDICATE_LIMITS.depth) fail(path || '/', `depth over limit (${PREDICATE_LIMITS.depth})`);

      const keys = Object.keys(node);
      if (keys.length !== 1) fail(path || '/', `exactly one operator key is required (${keys.length} found)`);
      const op = keys[0];
      if (!OPERATORS.has(op)) fail(`${path}/${op}`, `unknown operator "${op}"`);
      const body = node[op];

      if (op === 'equals' || op === 'in' || op === 'notEmpty') {
        last = leafResult(op, body, values, path);
        stack.pop();
        if (stack.length > 0) {
          const parent = stack[stack.length - 1];
          parent.acc = parent.op === 'all' ? parent.acc && last : parent.acc || last;
          if (parent.shortCircuit !== undefined && parent.acc === parent.shortCircuit) {
            parent.next = parent.kids.length;
          }
        }
        continue;
      }

      if (!Array.isArray(body) || body.length < 1) fail(`${path}/${op}`, `${op} must be a non-empty array`);
      frame.phase = 'collect';
      frame.op = op;
      frame.kids = body;
      frame.next = 0;
      frame.acc = op === 'all';
      frame.shortCircuit = op !== 'all';
      continue;
    }

    // collect
    if (frame.next < frame.kids.length) {
      const i = frame.next;
      frame.next += 1;
      stack.push({
        node: frame.kids[i],
        path: `${frame.path}/${frame.op}/${i}`,
        depth: frame.depth + 1,
        phase: 'enter',
      });
      continue;
    }

    last = frame.acc;
    stack.pop();
    if (stack.length > 0) {
      const parent = stack[stack.length - 1];
      parent.acc = parent.op === 'all' ? parent.acc && last : parent.acc || last;
      if (parent.shortCircuit !== undefined && parent.acc === parent.shortCircuit) {
        parent.next = parent.kids.length;
      }
    }
  }

  return last === true;
}
