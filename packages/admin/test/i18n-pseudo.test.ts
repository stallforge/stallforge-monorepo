import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pseudoLocalize, pseudoPack } from '../src/i18n/pseudo.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('pseudoLocalize empty string is brackets', () => {
  assert.equal(pseudoLocalize(''), '[]');
});

test('pseudoLocalize wraps and expands text', () => {
  const out = pseudoLocalize('Hello');
  assert.ok(out.startsWith('[') && out.endsWith(']'));
  assert.ok(out.length >= Math.ceil('Hello'.length * 1.4) + 2);
  assert.match(out, /[áéíóúÁÉÍÓÚñ]/);
});

test('pseudoLocalize keeps parameter tokens', () => {
  assert.match(pseudoLocalize('Hello, {name}'), /\{name\}/);
  assert.doesNotMatch(pseudoLocalize('Hello, {name}'), /\{ńámé\}/);
});

test('pseudoLocalize keeps escaped braces', () => {
  const out = pseudoLocalize('Show {{name}}');
  assert.match(out, /\{\{/);
  assert.match(out, /\}\}/);
});

test('pseudoPack keeps the same keys', () => {
  const pack = { 'generic.hello': 'Hello', 'generic.bye': 'Bye {name}' };
  const out = pseudoPack(pack);
  assert.deepEqual(Object.keys(out).sort(), Object.keys(pack).sort());
  assert.match(out['generic.bye'] ?? '', /\{name\}/);
});

test('english packs have no em dash or markup', () => {
  const dir = path.join(root, 'locales/en');
  for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith('.json'))) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.equal(text.includes('—'), false, name);
    const data = JSON.parse(text) as Record<string, string>;
    for (const [key, value] of Object.entries(data)) {
      assert.equal(value.includes('<'), false, `${name}:${key}`);
      assert.doesNotMatch(value, /\b(simply|just)\b/i, `${name}:${key}`);
    }
  }
});

test('copy-map count matches mapped ids and is at least 120', () => {
  const mapDir = path.join(root, 'locales/copy-map');
  const maps: Record<string, string | string[]> = {};
  let total = 0;
  for (const name of fs.readdirSync(mapDir).filter((e) => e.endsWith('.json'))) {
    const file = JSON.parse(fs.readFileSync(path.join(mapDir, name), 'utf8')) as {
      count: number;
      map: Record<string, string | string[]>;
    };
    assert.equal(file.count, Object.keys(file.map).length, name);
    total += file.count;
    Object.assign(maps, file.map);
  }
  assert.ok(total >= 120, `expected >= 120, got ${total}`);

  const english: Record<string, string> = {};
  for (const name of fs.readdirSync(path.join(root, 'locales/en')).filter((e) => e.endsWith('.json'))) {
    Object.assign(english, JSON.parse(fs.readFileSync(path.join(root, 'locales/en', name), 'utf8')));
  }
  for (const [copyId, target] of Object.entries(maps)) {
    const keys = Array.isArray(target) ? target : [target];
    for (const key of keys) {
      assert.ok(Object.hasOwn(english, key), `${copyId} -> missing ${key}`);
    }
  }

  for (const key of Object.keys(english)) {
    if (key.startsWith('ui.')) continue;
    const mapped = Object.values(maps).some((target) =>
      Array.isArray(target) ? target.includes(key) : target === key,
    );
    assert.ok(mapped, `unmapped english key ${key}`);
  }
});
