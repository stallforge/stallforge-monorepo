import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PAIRS, ratios } from '../src/contrast.mjs';
import { readBlocks } from './read-blocks.mjs';

const css = fs.readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');
const blocks = readBlocks(css);

const themes = {
  'admin light': (b) => ({ ...b.get(':root') }),
  'admin dark': (b) => ({ ...b.get(':root'), ...b.get('[data-theme="dark"]') }),
  'starter light': (b) => ({ ...b.get(':root'), ...b.get('[data-surface="storefront"]') }),
  'starter dark': (b) => ({
    ...b.get(':root'),
    ...b.get('[data-theme="dark"]'),
    ...b.get('[data-surface="storefront"]'),
    ...b.get('[data-surface="storefront"][data-theme="dark"]'),
  }),
};

for (const [name, theme] of Object.entries(themes)) {
  test(`${name}: every pair meets its minimum`, () => {
    const rows = ratios(theme(blocks));
    console.log(`${name}\n${rows.map((r) => `${r.id.padEnd(30)} ${r.ratio.toFixed(1)} (min ${r.min})`).join('\n')}`);
    assert.equal(rows.length, PAIRS.length);
    for (const row of rows) {
      assert.ok(row.ratio >= row.min, `${name} ${row.id} is ${row.ratio.toFixed(2)}, under ${row.min}`);
    }
  });
}
