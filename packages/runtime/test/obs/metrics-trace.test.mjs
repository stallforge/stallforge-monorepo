import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { createMetrics, loadMetricsToken } from '../../src/obs/metrics.mjs';
import { as, call, makeLayer } from '../http/helpers.mjs';

const spans = [];

before(() => {
  const provider = {
    getTracer() {
      return {
        startActiveSpan(name, options, fn) {
          const attrs = { ...(options?.attributes ?? {}) };
          let status = { code: SpanStatusCode.UNSET };
          const span = {
            setAttribute(k, v) {
              attrs[k] = v;
            },
            setStatus(s) {
              status = s;
            },
            end() {
              spans.push({ name, kind: options?.kind, attributes: { ...attrs }, status });
            },
          };
          return fn(span);
        },
      };
    },
  };
  trace.getTracerProvider().setDelegate(provider);
});

test('metrics counters, gauges, caps and token digests', async () => {
  const metrics = createMetrics();
  const c = metrics.counter('demo_total', 'demo', ['route']);
  c.inc({ route: 'a' });
  c.inc({ route: 'b\\n"' }, 2);
  assert.throws(() => c.inc({}, -1), /counter only goes up/);
  assert.throws(() => metrics.counter('demo_total', 'again'), /twice/);
  const g = metrics.gauge('demo_gauge', 'g');
  g.set({}, 3);
  g.inc({}, 1);
  g.dec({}, 2);
  const text = metrics.render();
  assert.match(text, /# HELP demo_total demo/);
  assert.match(text, /# TYPE demo_total counter/);
  assert.match(text, /demo_total\{route="b\\\\n\\""\} 2/);
  assert.match(text, /demo_gauge 2/);

  const capped = createMetrics();
  const many = capped.counter('series_total', 's', ['i']);
  for (let i = 0; i < 500; i += 1) many.inc({ i: String(i) });
  many.inc({ i: 'overflow-me' });
  assert.match(capped.render(), /series_total\{i="overflow"\} 1/);

  assert.equal(await loadMetricsToken(null), null);
  const dir = mkdtempSync(path.join(tmpdir(), 'metrics-token-'));
  const short = path.join(dir, 'short');
  writeFileSync(short, 'too-short');
  await assert.rejects(() => loadMetricsToken(short), /32/);
  const file = path.join(dir, 'token');
  const value = 'a'.repeat(32);
  writeFileSync(file, `${value}\n`);
  const token = await loadMetricsToken(file);
  assert.equal(token.matches(value), true);
  assert.equal(token.matches('wrong'), false);
});

test('layer counts by template and records SERVER spans', async () => {
  spans.length = 0;
  const metrics = createMetrics();
  const { layer } = makeLayer(
    [
      defineRoute({
        method: 'GET',
        path: '/t/item/:id',
        stages: STAGES,
        policy: { authenticated: true },
        handler: async (ctx) => {
          if (ctx.params.id === 'boom') throw new Error('fail');
          return { body: { id: ctx.params.id } };
        },
      }),
    ],
    { metrics },
  );
  assert.equal((await call(layer, 'GET', '/t/item/1', { headers: as('staff') })).status, 200);
  assert.equal((await call(layer, 'GET', '/t/item/boom', { headers: as('staff') })).status, 500);
  assert.equal((await call(layer, 'GET', '/t/missing')).status, 404);
  const rendered = metrics.render();
  assert.match(rendered, /http_requests_total\{method="GET",route="\/t\/item\/:id",status="200"\} 1/);
  assert.match(rendered, /http_requests_total\{method="GET",route="\/t\/item\/:id",status="500"\} 1/);
  assert.match(rendered, /http_requests_total\{method="GET",route="unmatched",status="404"\} 1/);
  assert.match(rendered, /http_requests_in_flight 0/);
  assert.equal(rendered.includes('/t/item/1'), false);

  const serverSpans = spans.filter((s) => s.kind === SpanKind.SERVER);
  assert.ok(serverSpans.some((s) => s.name === 'GET /t/item/:id' && s.attributes['http.route'] === '/t/item/:id'));
  const failed = serverSpans.find((s) => s.attributes['http.response.status_code'] === 500);
  assert.equal(failed?.status.code, SpanStatusCode.ERROR);
});
