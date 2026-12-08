import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { readBlocks } from './read-blocks.mjs';

const read = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const blocks = readBlocks(read('tokens.css'));
const SYSTEM = '@media (prefers-color-scheme: dark) > :root:not([data-theme="light"])';

export const LIGHT_AND_DARK_NAMES = [
  '--ds-bg',
  '--ds-bg-panel',
  '--ds-bg-hover',
  '--ds-bg-raised',
  '--ds-text',
  '--ds-text-muted',
  '--ds-text-subtle',
  '--ds-border',
  '--ds-border-control',
  '--ds-accent',
  '--ds-accent-hover',
  '--ds-accent-pressed',
  '--ds-on-accent',
  '--ds-accent-text',
  '--ds-accent-tint',
  '--ds-focus',
  '--ds-success',
  '--ds-success-bg',
  '--ds-success-border',
  '--ds-warning',
  '--ds-warning-bg',
  '--ds-warning-border',
  '--ds-danger',
  '--ds-danger-bg',
  '--ds-danger-border',
  '--ds-danger-fill',
  '--ds-danger-fill-hover',
  '--ds-on-danger',
  '--ds-scrim',
  '--ds-shadow-1',
  '--ds-shadow-2',
];

export const ROOT_ONLY_NAMES = [
  '--ds-accent-base',
  '--ds-space-1',
  '--ds-space-2',
  '--ds-space-3',
  '--ds-space-4',
  '--ds-space-5',
  '--ds-space-6',
  '--ds-space-7',
  '--ds-space-8',
  '--ds-size-target-min',
  '--ds-size-control',
  '--ds-size-row',
  '--ds-size-target-touch',
  '--ds-size-topbar',
  '--ds-size-sidebar',
  '--ds-size-rail',
  '--ds-size-form-max',
  '--ds-size-wrap',
  '--ds-radius-1',
  '--ds-radius-2',
  '--ds-radius-3',
  '--ds-radius-pill',
  '--ds-duration-1',
  '--ds-duration-2',
  '--ds-duration-3',
  '--ds-ease',
  '--ds-z-nav',
  '--ds-z-header',
  '--ds-z-popover',
  '--ds-z-dialog',
  '--ds-z-toast',
  '--ds-font-sans',
  '--ds-font-mono',
  '--ds-font-display',
  '--ds-text-meta',
  '--ds-text-body',
  '--ds-text-label',
  '--ds-text-heading',
  '--ds-text-display',
];

test('the light block and the dark block define every colour name of the plugin token list', () => {
  for (const name of LIGHT_AND_DARK_NAMES) {
    assert.ok(name in blocks.get(':root'), `${name} missing from the light block`);
    assert.ok(name in blocks.get('[data-theme="dark"]'), `${name} missing from the dark block`);
  }
});

test('non-colour names are defined once, in the root block', () => {
  for (const name of ROOT_ONLY_NAMES) assert.ok(name in blocks.get(':root'), name);
});

test('the system dark block equals the explicit dark block', () => {
  const system = { ...blocks.get(SYSTEM) };
  delete system['color-scheme'];
  const dark = { ...blocks.get('[data-theme="dark"]') };
  delete dark['color-scheme'];
  assert.deepEqual(system, dark);
});

test('the starter override changes exactly nine names in each theme', () => {
  assert.equal(Object.keys(blocks.get('[data-surface="storefront"]')).length, 9);
  assert.equal(Object.keys(blocks.get('[data-surface="storefront"][data-theme="dark"]')).length, 9);
});

test('theme.css holds references only: no colour literal', () => {
  const theme = read('theme.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(|oklch\(/i.test(theme), false);
});
