// Reference functions for the version header, the deprecation headers and the bulk envelope in
// specs/api-conventions.md.
export const API_VERSION_HEADER = 'Api-Version';
const VERSION_PATTERN = /^(0|[1-9][0-9]{0,5})$/;
const SUNSET_PATTERN =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (0[1-9]|[12][0-9]|3[01]) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} ([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60) GMT$/;

// supported: a list of integers. deprecated: an object that maps a supported version to its Sunset HTTP date.
export function negotiateVersion(headerValue, { supported, deprecated = {} }) {
  if (!Array.isArray(supported) || supported.length === 0 || !supported.every(Number.isInteger)) {
    throw new TypeError('supported must be a list of integers');
  }
  for (const [version, sunset] of Object.entries(deprecated)) {
    if (!supported.includes(Number(version))) throw new TypeError(`deprecated version ${version} is not supported`);
    if (typeof sunset !== 'string' || !SUNSET_PATTERN.test(sunset))
      throw new TypeError(`the sunset date of version ${version} is not an HTTP date`);
  }
  let version;
  if (headerValue === undefined || headerValue === null) {
    version = Math.max(...supported);
  } else if (
    typeof headerValue === 'string' &&
    VERSION_PATTERN.test(headerValue) &&
    supported.includes(Number(headerValue))
  ) {
    version = Number(headerValue);
  } else {
    return { ok: false, status: 400, code: 'bad_input', details: { supported: [...supported].sort((a, b) => a - b) } };
  }
  const headers = { [API_VERSION_HEADER]: String(version) };
  if (deprecated[version] !== undefined) {
    headers.Deprecation = 'true';
    headers.Sunset = deprecated[version];
  }
  return { ok: true, version, headers };
}

// outcomes: one { status, body?, error? } per operation, in order. A status of 400 or more is a failure and needs an error.
export function summarizeBulk(request, outcomes) {
  if (outcomes.length !== request.operations.length) throw new TypeError('there must be one outcome per operation');
  for (const outcome of outcomes) {
    if (outcome.status >= 400 && !outcome.error) throw new TypeError('a failed outcome needs an error');
  }
  const atomic = request.atomic !== false;
  const failedIndex = outcomes.findIndex((outcome) => outcome.status >= 400);
  const item = (outcome, index) =>
    outcome.status >= 400
      ? { index, status: outcome.status, error: outcome.error }
      : { index, status: outcome.status, ...(outcome.body === undefined ? {} : { body: outcome.body }) };
  if (atomic) {
    if (failedIndex >= 0) {
      const failed = outcomes[failedIndex];
      return {
        http_status: failed.status,
        applied: false,
        body: { error: { ...failed.error, details: { ...(failed.error.details ?? {}), index: failedIndex } } },
      };
    }
    return { http_status: 200, applied: true, body: { results: outcomes.map(item) } };
  }
  const results = outcomes.map(item);
  const failed = results.filter((result) => result.status >= 400).length;
  return {
    http_status: failed > 0 ? 207 : 200,
    applied: true,
    body: { results, summary: { succeeded: results.length - failed, failed } },
  };
}
