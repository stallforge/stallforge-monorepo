import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { topoSort } from '../../src/loader/order.mjs';

const node = (name, deps = [], required = false) => ({
  name,
  required,
  dependencies: deps.map((plugin) => ({ plugin, range: '^1.0.0' })),
});

describe('load order', () => {
  it('puts dependencies first and breaks ties by name', () => {
    assert.deepEqual(topoSort([node('c', ['a']), node('b'), node('a')]).order, ['a', 'b', 'c']);
    assert.deepEqual(topoSort([node('d', ['b']), node('b', ['a']), node('a'), node('c')]).order, ['a', 'b', 'c', 'd']);
  });

  it('puts a required plugin first among plugins that are ready together', () => {
    assert.deepEqual(topoSort([node('a'), node('z', [], true), node('m')]).order, ['z', 'a', 'm']);
  });

  it('returns the same order for any input order', () => {
    const nodes = [node('x', ['y']), node('y'), node('w', ['x', 'y']), node('v')];
    const expected = topoSort(nodes).order;
    assert.deepEqual(topoSort([...nodes].reverse()).order, expected);
  });

  it('reports a cycle, a self dependency and everything downstream of them', () => {
    const result = topoSort([node('a', ['b']), node('b', ['a']), node('c', ['a']), node('d'), node('s', ['s'])]);
    assert.deepEqual(result.order, ['d']);
    assert.deepEqual(result.cyclic, ['a', 'b', 'c', 's']);
  });

  it('ignores a dependency on a plugin that is not in the input', () => {
    assert.deepEqual(topoSort([node('m', ['ghost'])]), { order: ['m'], cyclic: [] });
  });
});
