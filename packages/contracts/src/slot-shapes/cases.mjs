// Helpers for the steps of a plugin case: substitution of earlier outputs and partial matching.
export function lookup(outputs, reference) {
  const [name, ...path] = String(reference).split('.');
  if (!Object.hasOwn(outputs, name)) throw new Error(`$step "${reference}": no earlier step is named "${name}"`);
  let current = outputs[name];
  for (const part of path) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part))
      throw new Error(`$step "${reference}": "${part}" does not exist in the output of step "${name}"`);
    current = current[part];
  }
  return current;
}

const isRef = (value) =>
  value !== null && typeof value === 'object' && Object.keys(value).length === 1 && '$step' in value;

export function substitute(value, outputs) {
  if (Array.isArray(value)) return value.map((item) => substitute(item, outputs));
  if (isRef(value)) return lookup(outputs, value.$step);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, outputs)]));
  return value;
}

export function stepReferences(value, out = []) {
  if (Array.isArray(value)) for (const item of value) stepReferences(item, out);
  else if (isRef(value)) out.push(String(value.$step));
  else if (value !== null && typeof value === 'object')
    for (const item of Object.values(value)) stepReferences(item, out);
  return out;
}

export function subsetProblems(expected, actual, path = '$') {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length)
      return [`${path}: expected a list of ${expected.length}`];
    return expected.flatMap((item, index) => subsetProblems(item, actual[index], `${path}[${index}]`));
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return [`${path}: expected an object`];
    return Object.keys(expected).flatMap((key) =>
      Object.hasOwn(actual, key)
        ? subsetProblems(expected[key], actual[key], `${path}.${key}`)
        : [`${path}.${key}: is missing`],
    );
  }
  return expected === actual ? [] : [`${path}: expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`];
}
