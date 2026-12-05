// A small span wrapper over the tracing API (a no-op without a registered SDK). Span names use route templates.
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { brand } from '#contracts/brand';

const tracer = trace.getTracer(`${brand.slug}-runtime`);

export const withSpan = (name, attributes, fn, kind = SpanKind.INTERNAL) =>
  tracer.startActiveSpan(name, { kind, attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });

export function finishSpan(span, status) {
  span.setAttribute('http.response.status_code', status);
  if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
}
