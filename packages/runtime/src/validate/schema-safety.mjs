// Route and plugin schemas are untrusted input to the compiler: refuse what turns a schema into an attack tool.
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/;

export function assertSafeSchema(node, path = 'schema', depth = 0) {
  const bad = (why) => new TypeError(`${path}: ${why}`);
  if (depth > 32) throw bad('schema is nested too deeply');
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) assertSafeSchema(item, `${path}/${i}`, depth + 1);
    return;
  }
  if ('$data' in node) throw bad('$data references are not allowed');
  if ('$id' in node) throw bad('$id is not allowed in a route schema');
  if (typeof node.$ref === 'string' && !node.$ref.startsWith('#')) throw bad('only local $ref values are allowed');
  if (typeof node.pattern === 'string') {
    if (!Number.isInteger(node.maxLength)) throw bad('a pattern needs a maxLength');
    if (node.pattern.length > 200 || NESTED_QUANTIFIER.test(node.pattern))
      throw bad('the pattern is too long or has nested quantifiers');
  }
  for (const [key, value] of Object.entries(node)) assertSafeSchema(value, `${path}/${key}`, depth + 1);
}
