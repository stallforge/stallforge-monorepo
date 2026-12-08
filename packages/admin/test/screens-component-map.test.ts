import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { COMPONENTS, CORE_OWNED } from '../../contracts/src/admin/components.mjs';

const source = fs.readFileSync(new URL('../src/screens/component-map.tsx', import.meta.url), 'utf8');
const mapped = [...source.matchAll(/^ {2}([A-Z][A-Za-z]+): [A-Za-z]+,$/gm)].map((m) => m[1]!);

test('every allowed component has a map entry and every map entry is allowed', () => {
  const allowed = Object.keys(COMPONENTS)
    .filter((name) => !(CORE_OWNED as readonly string[]).includes(name))
    .sort();
  assert.deepEqual([...mapped].sort(), allowed);
});
test('no core-owned component is mapped', () => {
  for (const name of CORE_OWNED as readonly string[]) assert.equal(mapped.includes(name), false, name);
});
test('the renderer files use no raw markup or code execution', () => {
  for (const file of ['links.ts', 'bindings.ts', 'actions.ts', 'tree.ts', 'render.tsx', 'component-map.tsx']) {
    const text = fs
      .readFileSync(new URL(`../src/screens/${file}`, import.meta.url), 'utf8')
      .split('\n')
      .filter((l) => !l.trim().startsWith('//'))
      .join('\n');
    for (const word of ['dangerouslySetInnerHTML', 'innerHTML', 'eval(', 'new Function', 'document.write']) {
      assert.equal(text.includes(word), false, `${file}: ${word}`);
    }
  }
});
