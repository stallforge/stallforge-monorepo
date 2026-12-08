import assert from 'node:assert/strict';
import test from 'node:test';
import { buildImportMap } from '../tools/importmap.mjs';

test('buildImportMap maps vendor entries with sorted keys', () => {
  const map = buildImportMap(
    {
      'vendor/react.ts': { file: 'react.abcdef12.js', name: 'react', isEntry: true },
      'vendor/react-dom.ts': { file: 'react-dom.abcdef12.js', name: 'react-dom', isEntry: true },
      'vendor/react-dom-client.ts': {
        file: 'react-dom-client.abcdef12.js',
        name: 'react-dom-client',
        isEntry: true,
      },
      'vendor/react-jsx-runtime.ts': {
        file: 'react-jsx-runtime.abcdef12.js',
        name: 'react-jsx-runtime',
        isEntry: true,
      },
      'vendor/admin-kit.ts': { file: 'admin-kit.abcdef12.js', name: 'admin-kit', isEntry: true },
    },
    '/admin/',
  );
  assert.deepEqual(Object.keys(map.imports), [
    'admin-kit',
    'react',
    'react-dom',
    'react-dom/client',
    'react/jsx-runtime',
  ]);
  assert.equal(map.imports.react, '/admin/vendor/react.abcdef12.js');
  assert.equal(map.imports['react-dom/client'], '/admin/vendor/react-dom-client.abcdef12.js');
  assert.equal(map.imports['admin-kit'], '/admin/vendor/admin-kit.abcdef12.js');
});

test('buildImportMap fails when an entry is missing', () => {
  assert.throws(() => buildImportMap({ 'vendor/react.ts': { file: 'react.abcdef12.js' } }, '/admin/'), /missing/i);
});
