import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const base = process.env.ADMIN_BASE ?? '/admin/';

export default defineConfig({
  base,
  plugins: [tailwindcss()],
  html: { cspNonce: '__CSP_NONCE__' },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    manifest: true,
    modulePreload: { polyfill: false },
    cssCodeSplit: true,
    rolldownOptions: {
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'admin-kit'],
      output: {
        // Runtime marks files immutable when the basename matches name.<hash>.ext
        entryFileNames: 'assets/[name].[hash].js',
        chunkFileNames: 'assets/[name].[hash].js',
        assetFileNames: 'assets/[name].[hash][extname]',
      },
    },
  },
});
