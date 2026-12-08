import assert from 'node:assert/strict';
import test from 'node:test';
import { type ConnEvent, type ConnState, INITIAL, nextConn } from '../src/shell/connection.ts';

const run = (events: ConnEvent[], from: ConnState = INITIAL) => events.reduce(nextConn, from);
test('first failure retries after 1 s', () =>
  assert.deepEqual(run([{ type: 'request-failed' }]), { status: 'retrying', attempt: 1, delayMs: 1000 }));
test('delays grow 1, 2, 5, 15 s and stay at 15 s', () => {
  const delays: number[] = [];
  let s: ConnState = INITIAL;
  for (let i = 0; i < 7; i += 1) {
    s = nextConn(s, { type: 'request-failed' });
    if (s.status === 'retrying') delays.push(s.delayMs);
  }
  assert.deepEqual(delays, [1000, 2000, 5000, 15000, 15000, 15000, 15000]);
});
test('recovery is flagged once', () => {
  const back = run([{ type: 'request-failed' }, { type: 'request-ok' }]);
  assert.deepEqual(back, { status: 'online', restored: true });
  assert.deepEqual(nextConn(back, { type: 'request-ok' }), { status: 'online', restored: false });
});
test('offline ignores failures and a request ok recovers', () => {
  assert.deepEqual(run([{ type: 'browser-offline' }, { type: 'request-failed' }]), { status: 'offline' });
  assert.deepEqual(run([{ type: 'browser-offline' }, { type: 'request-ok' }]), { status: 'online', restored: true });
});
test('coming back online retries at once', () =>
  assert.deepEqual(run([{ type: 'browser-offline' }, { type: 'browser-online' }]), {
    status: 'retrying',
    attempt: 1,
    delayMs: 0,
  }));
test('retry now zeroes the wait and keeps the attempt', () =>
  assert.deepEqual(run([{ type: 'request-failed' }, { type: 'request-failed' }, { type: 'retry-now' }]), {
    status: 'retrying',
    attempt: 2,
    delayMs: 0,
  }));
test('online ignores retry-now and browser-online', () => {
  assert.equal(nextConn(INITIAL, { type: 'retry-now' }), INITIAL);
  assert.equal(nextConn(INITIAL, { type: 'browser-online' }), INITIAL);
});
