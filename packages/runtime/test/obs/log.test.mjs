import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger, redact, revealed, silentLogger } from '../../src/obs/log.mjs';

test('one JSON line per record; head fields win; sensitive values redacted', () => {
  const lines = [];
  const logger = createLogger({
    write: (line) => lines.push(line),
    now: () => new Date('2020-01-01T00:00:00.000Z'),
    level: 'debug',
  });
  logger.info('hello', {
    time: 'overwrite',
    level: 'overwrite',
    event: 'overwrite',
    password: 'secret',
    nested: { token: 'x' },
  });
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.deepEqual([record.time, record.level, record.event], ['2020-01-01T00:00:00.000Z', 'info', 'hello']);
  assert.equal(record.password, '[redacted]');
  assert.equal(record.nested.token, '[redacted]');
  assert.equal(redact('Bearer abc.def'), '[redacted]');
  assert.equal(redact({ setup: revealed('SHOW-ME') }).setup, 'SHOW-ME');
  const circular = {};
  circular.self = circular;
  assert.equal(redact(circular).self, '[circular]');
  assert.match(redact(new Uint8Array(4)), /binary/);
  assert.equal(redact(new Error('Bearer token')).message, '[redacted]');
  const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
  assert.equal(redact(deep).a.b.c.d.e.f, '[truncated]');
  silentLogger.info('noop');
  const child = logger.child({ request_id: 'r1' });
  child.warn('child_event');
  assert.equal(JSON.parse(lines.at(-1)).request_id, 'r1');
  const filtered = [];
  createLogger({ write: (l) => filtered.push(l), level: 'warn' }).info('skip');
  assert.equal(filtered.length, 0);
  createLogger({
    write: () => {
      throw new Error('closed');
    },
  }).info('still_ok');
});
