import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { assertTimeZone, localToInstant, windowState } from '../src/window.ts';

const at = (iso: string) => new Date(iso);
const NY = 'America/New_York';

describe('window boundaries', () => {
  test('start is inclusive and end is exclusive in UTC', () => {
    const starts = localToInstant('2027-06-01T00:00', 'UTC').toISOString();
    const ends = localToInstant('2027-06-02T00:00', 'UTC').toISOString();
    assert.equal(starts, '2027-06-01T00:00:00.000Z');
    const window = { starts_at: starts, ends_at: ends };
    assert.equal(windowState(at('2027-05-31T23:59:59Z'), window), 'not_started');
    assert.equal(windowState(at('2027-06-01T00:00:00Z'), window), 'open');
    assert.equal(windowState(at('2027-06-01T23:59:59Z'), window), 'open');
    assert.equal(windowState(at('2027-06-02T00:00:00Z'), window), 'ended');
  });

  test('start is inclusive and end is exclusive in Asia/Kolkata', () => {
    const starts = localToInstant('2027-06-01T00:00', 'Asia/Kolkata').toISOString();
    const ends = localToInstant('2027-06-02T00:00', 'Asia/Kolkata').toISOString();
    assert.equal(starts, '2027-05-31T18:30:00.000Z');
    assert.equal(ends, '2027-06-01T18:30:00.000Z');
    const window = { starts_at: starts, ends_at: ends };
    assert.equal(windowState(at('2027-05-31T18:29:59Z'), window), 'not_started');
    assert.equal(windowState(at('2027-05-31T18:30:00Z'), window), 'open');
    assert.equal(windowState(at('2027-06-01T18:29:59Z'), window), 'open');
    assert.equal(windowState(at('2027-06-01T18:30:00Z'), window), 'ended');
  });

  test('an open-ended window is open on both sides', () => {
    assert.equal(windowState(at('2027-01-01T00:00:00Z'), { starts_at: null, ends_at: null }), 'open');
  });

  test('seconds in the local text are honored', () => {
    assert.equal(localToInstant('2027-06-01T10:15:30', 'UTC').toISOString(), '2027-06-01T10:15:30.000Z');
  });
});

describe('daylight saving changes', () => {
  test('an end inside the repeated fall-back hour resolves to the earlier instant and stays ended', () => {
    const ends = localToInstant('2027-11-07T01:30', NY).toISOString();
    assert.equal(ends, '2027-11-07T05:30:00.000Z');
    const window = { starts_at: null, ends_at: ends };
    assert.equal(windowState(at('2027-11-07T05:29:59Z'), window), 'open');
    assert.equal(windowState(at('2027-11-07T05:30:00Z'), window), 'ended');
    assert.equal(windowState(at('2027-11-07T06:15:00Z'), window), 'ended');
  });

  test('a start inside the spring-forward gap resolves to the first instant after the gap', () => {
    const starts = localToInstant('2027-03-14T02:30', NY).toISOString();
    assert.equal(starts, '2027-03-14T07:30:00.000Z');
    const window = { starts_at: starts, ends_at: null };
    assert.equal(windowState(at('2027-03-14T07:29:59Z'), window), 'not_started');
    assert.equal(windowState(at('2027-03-14T07:30:00Z'), window), 'open');
  });

  test('midnight to midnight across spring forward is a 23 hour window', () => {
    const starts = localToInstant('2027-03-14T00:00', NY).toISOString();
    const ends = localToInstant('2027-03-15T00:00', NY).toISOString();
    assert.equal(starts, '2027-03-14T05:00:00.000Z');
    assert.equal(ends, '2027-03-15T04:00:00.000Z');
    assert.equal(Date.parse(ends) - Date.parse(starts), 23 * 3_600_000);
    const window = { starts_at: starts, ends_at: ends };
    assert.equal(windowState(at('2027-03-15T03:59:59Z'), window), 'open');
    assert.equal(windowState(at('2027-03-15T04:00:00Z'), window), 'ended');
  });
});

describe('bad input', () => {
  test('an unknown zone is not_configured', () => {
    assert.throws(
      () => assertTimeZone('Mars/Base'),
      (error: { code?: string }) => error.code === 'not_configured',
    );
    assert.equal(assertTimeZone('Asia/Kolkata'), 'Asia/Kolkata');
  });

  test('an impossible date or a malformed text is bad_input', () => {
    for (const text of ['2027-02-30T10:00', '2027-13-01T00:00', '2027-06-01', '2027-06-01T24:00', 'soon']) {
      assert.throws(
        () => localToInstant(text, 'UTC'),
        (error: { code?: string }) => error.code === 'bad_input',
        text,
      );
    }
  });
});
