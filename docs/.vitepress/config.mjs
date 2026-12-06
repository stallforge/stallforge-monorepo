import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';
import { brand } from '../../packages/contracts/src/brand/index.mjs';
import { buildSidebar } from './sidebar.mjs';
import { DOCS_BASE } from './site.mjs';

const docsRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

export default defineConfig({
  title: brand.displayName,
  description: 'Developer documentation for the headless commerce kernel and plugins.',
  base: DOCS_BASE,
  cleanUrls: true,
  srcExclude: ['**/README.md'],
  // Existing pages link into packages/ for RFCs and slot specs. Those targets sit outside
  // the docs tree, so VitePress cannot resolve them; the offline docs check still reports them.
  ignoreDeadLinks: [(link) => /(^|\/)\.\.(\/|$)/.test(link) || link.includes('/packages/')],
  themeConfig: {
    search: { provider: 'local' },
    editLink: {
      pattern: 'https://github.com/stallforge/stallforge-monorepo/edit/main/docs/:path',
      text: 'Edit this page',
    },
    sidebar: buildSidebar(docsRoot),
  },
});
