// Boundary rules for money and dates, applied by the host to event payloads, audit details and JSON fetch
// bodies and answers. Money is a string of integer minor units, so a number in a money-named field is
// refused. Dates are ISO strings, so a date-named field that is neither an ISO string nor null is refused.
// Counts and sequences stay numbers. The input has already passed the plain-data check.
const MONEY_NAME = /(^|_)(amount|price|total|tax|captured|refunded)$|_minor$/;
const DATE_NAME = /(^|_)(at|date)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2}))?$/;

const problem = (path, reason, message) => ({ path, reason, message: `${path}: ${message}` });

// Returns null, or { path, reason, message } for the first field that breaks a rule.
export function findShapeProblem(value, path = '$') {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = findShapeProblem(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [key, item] of Object.entries(value)) {
    const here = `${path}.${key}`;
    if (MONEY_NAME.test(key) && typeof item === 'number') {
      return problem(here, 'money_not_string', 'money must be a string of integer minor units, not a number');
    }
    if (
      DATE_NAME.test(key) &&
      item !== null &&
      (typeof item !== 'string' || !ISO_DATE.test(item) || Number.isNaN(Date.parse(item)))
    ) {
      return problem(here, 'date_not_iso', 'a date must be an ISO 8601 string or null');
    }
    const found = findShapeProblem(item, here);
    if (found) return found;
  }
  return null;
}

// A copy in which every field named exactly `amount` that holds a non-negative safe integer is its digit string. Used
// only to check a JSON request body to the plugin's declared integer amount host; the body itself is sent unchanged.
export function integerAmountsAsText(value) {
  if (Array.isArray(value)) return value.map(integerAmountsAsText);
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = key === 'amount' && Number.isSafeInteger(item) && item >= 0 ? String(item) : integerAmountsAsText(item);
  }
  return out;
}
