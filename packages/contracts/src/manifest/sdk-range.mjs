// Matches a plugin's sdk range against the running SDK version. Supported ranges: exact, ^, ~ and >=.
const RANGE = /^(\^|~|>=)?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export function parseRange(range) {
  const match = typeof range === 'string' ? RANGE.exec(range) : null;
  if (!match) throw new TypeError(`not a valid sdk range: ${String(range)}`);
  return { op: match[1] ?? '=', version: [Number(match[2]), Number(match[3]), Number(match[4])] };
}

export function parseVersion(version) {
  const match = typeof version === 'string' ? VERSION.exec(version) : null;
  if (!match) throw new TypeError(`not a valid version: ${String(version)}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

export function sdkSatisfies(range, version) {
  const { op, version: wanted } = parseRange(range);
  const actual = parseVersion(version);
  const order = compare(actual, wanted);
  if (op === '>=') return order >= 0;
  if (op === '~') return actual[0] === wanted[0] && actual[1] === wanted[1] && actual[2] >= wanted[2];
  if (op === '^') {
    if (wanted[0] > 0) return actual[0] === wanted[0] && order >= 0;
    if (wanted[1] > 0) return actual[0] === 0 && actual[1] === wanted[1] && actual[2] >= wanted[2];
    return order === 0;
  }
  return order === 0;
}

export function explainRange(range, version) {
  return `plugin needs sdk ${range} but this host runs sdk ${version}`;
}
