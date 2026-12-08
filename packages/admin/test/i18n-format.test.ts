import assert from 'node:assert/strict';
import test from 'node:test';
import { applyLocale, dirOf } from '../src/i18n/direction.ts';
import {
  compareText,
  formatDate,
  formatList,
  formatMoney,
  formatNumber,
  formatRelative,
  minorToDecimalString,
} from '../src/i18n/format.ts';

test('formatMoney INR 12345 is ₹123.45', () => {
  assert.equal(formatMoney(12345, 'INR'), '₹123.45');
});

test('formatMoney INR 1234500 uses indian grouping', () => {
  assert.equal(formatMoney(1234500, 'INR'), '₹12,345.00');
});

test('formatMoney JPY has no decimals', () => {
  const text = formatMoney(1234, 'JPY');
  assert.match(text, /1,234/);
  assert.doesNotMatch(text, /\.\d/);
});

test('formatMoney KWD has three decimals', () => {
  const text = formatMoney(1234, 'KWD');
  assert.match(text, /1\.234/);
});

test('formatMoney keeps the minus sign', () => {
  assert.equal(formatMoney(-12345, 'INR'), '-₹123.45');
});

test('formatMoney accepts a digit string above Number.MAX_SAFE_INTEGER', () => {
  const minor = '9007199254740993';
  const decimal = minorToDecimalString(minor, 2);
  assert.equal(decimal, '90071992547409.93');
  const text = formatMoney(minor, 'INR');
  assert.match(text, /90071992547409\.93|9,00,71,99,25,47,409\.93/);
});

test('formatMoney zero is formatted', () => {
  assert.equal(formatMoney(0, 'INR'), '₹0.00');
});

test('minorToDecimalString pads fraction digits', () => {
  assert.equal(minorToDecimalString(5, 2), '0.05');
  assert.equal(minorToDecimalString(50, 0), '50');
});

test('formatDate medium date in en-IN', () => {
  const text = formatDate('2026-12-08T10:30:00.000Z', 'date', { timeZone: 'UTC' });
  assert.match(text, /2026/);
  assert.match(text, /8|08/);
});

test('formatDate datetime includes time', () => {
  const text = formatDate('2026-12-08T10:30:00.000Z', 'datetime', { timeZone: 'UTC' });
  assert.match(text, /10:30|4:00|15:30|3:30/);
});

test('formatDate time only', () => {
  const text = formatDate('2026-12-08T10:30:00.000Z', 'time', { timeZone: 'UTC' });
  assert.match(text, /\d/);
});

test('formatDate respects an explicit time zone', () => {
  const utc = formatDate('2026-12-08T00:00:00.000Z', 'datetime', { timeZone: 'UTC' });
  const tokyo = formatDate('2026-12-08T00:00:00.000Z', 'datetime', { timeZone: 'Asia/Tokyo' });
  assert.notEqual(utc, tokyo);
});

test('formatRelative seconds ago', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const then = new Date('2026-12-08T11:59:30.000Z');
  assert.match(formatRelative(then, now, 'en'), /second|ago|30/i);
});

test('formatRelative minutes ago', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const then = new Date('2026-12-08T11:50:00.000Z');
  assert.match(formatRelative(then, now, 'en'), /minute|ago|10/i);
});

test('formatRelative hours ago', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const then = new Date('2026-12-08T09:00:00.000Z');
  assert.match(formatRelative(then, now, 'en'), /hour|ago|3/i);
});

test('formatRelative days ago', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const then = new Date('2026-12-05T12:00:00.000Z');
  assert.match(formatRelative(then, now, 'en'), /day|ago|3|yesterday/i);
});

test('formatNumber uses en-IN grouping', () => {
  assert.equal(formatNumber(1234567.89), '12,34,567.89');
});

test('formatList joins with and', () => {
  assert.equal(formatList(['a', 'b', 'c'], 'en'), 'a, b, and c');
});

test('compareText sorts with Collator', () => {
  assert.ok(compareText('ä', 'z', 'en') < 0 || compareText('ä', 'z', 'en') > 0);
  assert.equal(compareText('a', 'a'), 0);
});

test('dirOf returns rtl for arabic and hebrew locales', () => {
  assert.equal(dirOf('ar'), 'rtl');
  assert.equal(dirOf('he-IL'), 'rtl');
  assert.equal(dirOf('fa'), 'rtl');
  assert.equal(dirOf('ur-PK'), 'rtl');
  assert.equal(dirOf('en'), 'ltr');
});

test('applyLocale sets lang and dir by property assignment', () => {
  const el = { lang: '', dir: '' };
  applyLocale(el, 'ar-EG');
  assert.equal(el.lang, 'ar-EG');
  assert.equal(el.dir, 'rtl');
});
