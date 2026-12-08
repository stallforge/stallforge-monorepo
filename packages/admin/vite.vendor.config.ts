import path from 'node:path';
import { defineConfig } from 'vite';

const base = process.env.ADMIN_BASE ?? '/admin/';

export default defineConfig({
  base,
  publicDir: false,
  build: {
    outDir: 'dist/vendor',
    emptyOutDir: true,
    copyPublicDir: false,
    manifest: true,
    lib: {
      entry: {
        react: path.resolve('vendor/react.ts'),
        'react-dom': path.resolve('vendor/react-dom.ts'),
        'react-dom-client': path.resolve('vendor/react-dom-client.ts'),
        'react-jsx-runtime': path.resolve('vendor/react-jsx-runtime.ts'),
        'admin-kit': path.resolve('vendor/admin-kit.ts'),
      },
      formats: ['es'],
    },
    rolldownOptions: {
      output: {
        entryFileNames: '[name].[hash].js',
        chunkFileNames: 'chunk-[name].[hash].js',
        manualChunks(id) {
          if (id.includes(`${path.sep}node_modules${path.sep}`)) return 'shared';
          return undefined;
        },
      },
    },
  },
});
