import assert from 'node:assert/strict';
import test from 'node:test';
import { interpolate } from '../src/i18n/interpolate.ts';
import { pluralKey } from '../src/i18n/plural.ts';
import { lookup, type PackSet, t } from '../src/i18n/resolve.ts';

const english = Object.freeze({
  'generic.hello': 'Hello',
  'generic.greet': 'Hello, {name}',
  'generic.escaped': 'Show {{name}} literally',
  'generic.unknown': 'Hi {missing}',
  'generic.items_one': '{count} item',
  'generic.items_other': '{count} items',
  'generic.items_few': '{count} few items',
  'generic.items_many': '{count} many items',
});

const instance = Object.freeze({
  'generic.hello': 'Instance hello',
  'generic.only_instance': 'From instance',
});

const user = Object.freeze({
  'generic.hello': 'User hello',
});

const packs: PackSet = { user, instance, english };

test('user pack wins over instance and english', () => {
  assert.equal(lookup('generic.hello', packs), 'User hello');
  assert.equal(t('generic.hello', packs), 'User hello');
});

test('instance pack wins over english when user misses the key', () => {
  assert.equal(lookup('generic.only_instance', { instance, english }), 'From instance');
  assert.equal(t('generic.only_instance', { instance, english }), 'From instance');
});

test('english is the last fallback', () => {
  assert.equal(lookup('generic.greet', { english }), 'Hello, {name}');
  assert.equal(t('generic.greet', { english }, { name: 'Ada' }), 'Hello, Ada');
});

test('missing everywhere returns production key or development marker', () => {
  assert.equal(t('generic.missing', { english }, {}, 'en', 'production'), 'generic.missing');
  assert.equal(t('generic.missing', { english }, {}, 'en', 'development'), '[[generic.missing]]');
});

test('interpolation replaces named parameters', () => {
  assert.equal(interpolate('Hello, {name}', { name: 'Ada' }), 'Hello, Ada');
  assert.equal(t('generic.greet', { english }, { name: 'Ada' }), 'Hello, Ada');
});

test('doubled braces escape a literal brace', () => {
  assert.equal(interpolate('Show {{name}} literally'), 'Show {name} literally');
  assert.equal(t('generic.escaped', { english }), 'Show {name} literally');
});

test('unknown parameters stay written and can be reported', () => {
  const report = { unknown: [] as string[] };
  assert.equal(interpolate('Hi {missing}', {}, report), 'Hi {missing}');
  assert.deepEqual(report.unknown, ['missing']);
  assert.equal(t('generic.unknown', { english }), 'Hi {missing}');
});

test('plural one category', () => {
  assert.equal(pluralKey('generic.items', 1, 'en'), 'generic.items_one');
  assert.equal(t('generic.items', { english }, { count: 1 }, 'en'), '1 item');
});

test('plural other category', () => {
  assert.equal(pluralKey('generic.items', 5, 'en'), 'generic.items_other');
  assert.equal(t('generic.items', { english }, { count: 5 }, 'en'), '5 items');
});

test('plural few category for a locale that uses it', () => {
  // Russian uses "few" for 2, 3, 4.
  assert.equal(pluralKey('generic.items', 2, 'ru'), 'generic.items_few');
  assert.equal(t('generic.items', { english }, { count: 2 }, 'ru'), '2 few items');
});

test('plural many category for a locale that uses it', () => {
  assert.equal(pluralKey('generic.items', 5, 'ru'), 'generic.items_many');
  assert.equal(t('generic.items', { english }, { count: 5 }, 'ru'), '5 many items');
});

test('english string is preferred over returning the bare key', () => {
  assert.notEqual(t('generic.hello', { english }), 'generic.hello');
  assert.equal(t('generic.hello', { english }), 'Hello');
});
