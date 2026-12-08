import assert from 'node:assert/strict';
import test from 'node:test';
import { change, languageLabel, resolveTheme } from '../src/pages/preferences/model.ts';

test('resolveTheme follows the system preference only for system', () => {
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
});

test('change returns next and revert values', () => {
  const current = { locale: 'en', theme: 'system' as const, density: 'comfortable' as const, shortcuts: true };
  const { next, revert } = change(current, 'theme', 'dark');
  assert.equal(next.theme, 'dark');
  assert.deepEqual(revert, current);
});

test('languageLabel returns a name from the locale itself', () => {
  assert.equal(typeof languageLabel('en'), 'string');
  assert.ok(languageLabel('en').length > 0);
});
