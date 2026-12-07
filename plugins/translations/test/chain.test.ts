import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalLocale, localeChain, preferredLocale, resolveFields } from '../src/chain.ts';

test('canonicalLocale normalizes casing and rejects invalid tags', () => {
  assert.equal(canonicalLocale('pt-br'), 'pt-BR');
  assert.equal(canonicalLocale('EN'), 'en');
  assert.equal(canonicalLocale('zh-hant-tw'), 'zh-Hant-TW');
  assert.equal(canonicalLocale('english'), null);
  assert.equal(canonicalLocale(''), null);
  assert.equal(canonicalLocale('*'), null);
  assert.equal(canonicalLocale(1), null);
});

test('localeChain builds requested, language, store default, default language, then en', () => {
  assert.deepEqual(localeChain('pt-BR', 'de'), ['pt-BR', 'pt', 'de', 'en']);
  assert.deepEqual(localeChain('de', 'de'), ['de', 'en']);
  assert.deepEqual(localeChain(null, null), ['en']);
  assert.deepEqual(localeChain('en', 'fr-CA'), ['en', 'fr-CA', 'fr']);
});

test('preferredLocale picks the highest q valid tag and keeps header order on ties', () => {
  assert.equal(preferredLocale('fr;q=0.5, de-CH;q=0.9, *;q=0.1'), 'de-CH');
  assert.equal(preferredLocale('fr, de'), 'fr');
  assert.equal(preferredLocale('x'), null);
  assert.equal(preferredLocale(undefined), null);
  assert.equal(preferredLocale('fr;q=0, de'), 'de');
  const long = `${'a'.repeat(500)},fr`;
  assert.equal(preferredLocale(long), null);
});

test('resolveFields picks the best locale per field and reports which locale won', () => {
  const chain = ['fr', 'en'];
  const resolved = resolveFields(chain, [
    { locale: 'en', field: 'title', content: 'Hello' },
    { locale: 'fr', field: 'title', content: 'Bonjour' },
    { locale: 'en', field: 'description', content: 'Desc' },
  ]);
  assert.deepEqual(resolved.fields, { description: 'Desc', title: 'Bonjour' });
  assert.deepEqual(resolved.resolved_locales, { description: 'en', title: 'fr' });
});
