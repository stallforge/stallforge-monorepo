import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = path.join(root, 'dist/vendor');
const base = process.env.ADMIN_BASE ?? '/admin/';

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const result = await build({
  configFile: false,
  root,
  base,
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir,
    emptyOutDir: true,
    copyPublicDir: false,
    manifest: true,
    lib: {
      entry: {
        react: path.join(root, 'vendor/react.ts'),
        'react-dom': path.join(root, 'vendor/react-dom.ts'),
        'react-dom-client': path.join(root, 'vendor/react-dom-client.ts'),
        'react-jsx-runtime': path.join(root, 'vendor/react-jsx-runtime.ts'),
        'admin-kit': path.join(root, 'vendor/admin-kit.ts'),
      },
      formats: ['es'],
    },
    rolldownOptions: {
      output: {
        entryFileNames: '[name].[hash].js',
        chunkFileNames: 'chunk-[name].[hash].js',
        // One shared chunk for React and Base UI so the import map entries share a single
        // React runtime (the acceptance check greps for react.transitional.element).
        manualChunks(id) {
          if (id.includes(`${path.sep}node_modules${path.sep}`)) return 'shared';
          return undefined;
        },
      },
    },
  },
});

const outputs = Array.isArray(result) ? result : [result];
const entries = outputs
  .flatMap((output) => output.output ?? [])
  .filter((chunk) => chunk.type === 'chunk' && chunk.isEntry);
if (entries.length < 5) {
  throw new Error(`vendor build expected 5 entries, got ${entries.length}`);
}

// Vite already wrote dist/vendor/.vite/manifest.json when manifest: true.
const manifestPath = path.join(outDir, '.vite/manifest.json');
writeFileSync(
  path.join(outDir, '.vite/.build-ok'),
  `${new Date().toISOString()} entries=${entries.map((e) => e.fileName).join(',')}\n`,
);
void manifestPath;
