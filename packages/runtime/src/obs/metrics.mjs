// Hand-written counters and gauges in the Prometheus text format. Labels hold route templates, never concrete paths,
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const MAX_SERIES = 500;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const esc = (v) => String(v).replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');

export function createMetrics() {
  const families = new Map();
  function define(type, name, help, labels) {
    if (!NAME.test(name) || !labels.every((l) => NAME.test(l)))
      throw new TypeError(`bad metric or label name: ${name}`);
    if (families.has(name)) throw new Error(`metric defined twice: ${name}`);
    const family = { type, name, help, labels, series: new Map() };
    families.set(name, family);
    return (values) => {
      let cells = family.labels.map((l) => String(values[l] ?? ''));
      if (!family.series.has(cells.join('\u0000')) && family.series.size >= MAX_SERIES)
        cells = family.labels.map(() => 'overflow');
      const key = cells.join('\u0000');
      if (!family.series.has(key)) family.series.set(key, { cells, value: 0 });
      return family.series.get(key);
    };
  }
  return {
    counter(name, help, labels = []) {
      const at = define('counter', name, help, labels);
      return {
        inc(values = {}, by = 1) {
          if (!Number.isFinite(by) || by < 0) throw new RangeError('a counter only goes up');
          at(values).value += by;
        },
      };
    },
    gauge(name, help, labels = []) {
      const at = define('gauge', name, help, labels);
      return {
        set(values, v) {
          at(values).value = v;
        },
        inc(values = {}, by = 1) {
          at(values).value += by;
        },
        dec(values = {}, by = 1) {
          at(values).value -= by;
        },
      };
    },
    render() {
      const lines = [];
      for (const { type, name, help, labels, series } of families.values()) {
        lines.push(`# HELP ${name} ${help.replaceAll('\n', ' ')}`, `# TYPE ${name} ${type}`);
        for (const { cells, value } of series.values()) {
          const pairs = labels.map((l, i) => `${l}="${esc(cells[i])}"`);
          lines.push(`${name}${pairs.length ? `{${pairs.join(',')}}` : ''} ${value}`);
        }
      }
      return `${lines.join('\n')}\n`;
    },
  };
}

export function registerHttpMetrics(metrics) {
  // Hot activation rebuilds the route layer against the same metrics object; reuse the first registration.
  if (metrics.__httpHooks !== undefined) return metrics.__httpHooks;
  const requests = metrics.counter('http_requests_total', 'Requests answered, by method, route template and status.', [
    'method',
    'route',
    'status',
  ]);
  const inFlight = metrics.gauge('http_requests_in_flight', 'Requests being handled now.');
  const hooks = {
    started: () => inFlight.inc(),
    finished({ method, route, status }) {
      inFlight.dec();
      requests.inc({ method: METHODS.has(method) ? method : 'OTHER', route, status });
    },
  };
  metrics.__httpHooks = hooks;
  return hooks;
}

// The scraper token lives in a file. Only its SHA-256 digest is kept, and comparison is constant time.
export async function loadMetricsToken(filePath) {
  if (!filePath) return null;
  const value = (await readFile(filePath, 'utf8')).trim();
  if (value.length < 32) throw new Error('the metrics token file must hold at least 32 characters');
  const digest = createHash('sha256').update(value).digest();
  return {
    matches: (candidate) =>
      typeof candidate === 'string' && timingSafeEqual(createHash('sha256').update(candidate).digest(), digest),
  };
}
