import assert from 'node:assert/strict';
import test from 'node:test';
import { createLogger, REDACTED, redact, reveal } from '../src/log/index.mjs';

function capture(options = {}) {
  const lines = [];
  const logger = createLogger({
    write: (line) => lines.push(line),
    now: () => new Date('2026-01-02T03:04:05.000Z'),
    ...options,
  });
  return { lines, logger, last: () => JSON.parse(lines.at(-1)) };
}

test('each call writes exactly one JSON line; levels below the threshold are dropped', () => {
  const { lines, logger, last } = capture({ level: 'info' });
  logger.info('hello', { a: 1 });
  logger.debug('dropped');
  assert.equal(lines.length, 1);
  assert.ok(lines[0].endsWith('\n') && !lines[0].slice(0, -1).includes('\n'));
  assert.deepEqual(last(), { time: '2026-01-02T03:04:05.000Z', level: 'info', msg: 'hello', a: 1 });
  assert.throws(() => createLogger({ level: 'loud' }), /unknown log level/);
});

test('sensitive keys are redacted at any depth and reveal passes exactly one value', () => {
  const { logger, last } = capture();
  logger.info('x', {
    user: { name: 'ann', password: 'p', nested: { apiKey: 'k', api_key: 'k', note: 'ok' } },
    headers: { authorization: 'Bearer abc', cookie: 'sid=1', accept: 'json' },
    list: [{ token: 't', fine: 1 }],
    sessionId: 's',
    setup_token: reveal('visible'),
  });
  const out = last();
  assert.deepEqual(
    [out.user.name, out.user.nested.note, out.headers.accept, out.list[0].fine, out.setup_token],
    ['ann', 'ok', 'json', 1, 'visible'],
  );
  for (const value of [
    out.user.password,
    out.user.nested.apiKey,
    out.user.nested.api_key,
    out.headers.authorization,
    out.headers.cookie,
    out.list[0].token,
    out.sessionId,
  ]) {
    assert.equal(value, REDACTED);
  }
});

test('cycles, depth, long strings, bigints, errors and bytes are handled, and a prototype key pollutes nothing', () => {
  const loop = { name: 'loop' };
  loop.self = loop;
  const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
  const err = Object.assign(new Error('boom'), { code: 'E_X' });
  const out = JSON.parse(
    JSON.stringify(redact({ loop, deep, long: 'x'.repeat(5000), big: 12n, err, bytes: Buffer.alloc(7) })),
  );
  assert.deepEqual(
    [out.loop.self, out.deep.a.b.c.d.e, out.big, out.bytes],
    ['[circular]', '[depth limit]', '12', '[7 bytes]'],
  );
  assert.ok(out.long.length < 2100);
  assert.deepEqual(out.err, { name: 'Error', message: 'boom', code: 'E_X' });
  const proto = redact(JSON.parse('{"__proto__": {"polluted": 1}}'));
  assert.equal({}.polluted, undefined);
  assert.ok(Object.keys(proto).includes('__proto__'));
});

test('fields cannot overwrite time, level or message; child loggers merge base fields; a failing output never throws', () => {
  const { logger, last } = capture();
  logger.info('real', { level: 'fake', msg: 'fake', time: 'fake' });
  assert.deepEqual([last().level, last().msg, last().field_level], ['info', 'real', 'fake']);
  logger.child({ component: 'store', token: 'hide' }).warn('careful');
  assert.deepEqual([last().component, last().token], ['store', REDACTED]);
  const broken = createLogger({
    write: () => {
      throw new Error('EPIPE');
    },
  });
  assert.doesNotThrow(() => broken.error('still fine'));
});

test('Bearer and Basic credential-looking strings are redacted as values', () => {
  assert.equal(redact('Bearer abc.def'), REDACTED);
  assert.equal(redact('Basic dXNlcjpwYXNz'), REDACTED);
  assert.equal(redact(new Error('Bearer token')).message, REDACTED);
});
