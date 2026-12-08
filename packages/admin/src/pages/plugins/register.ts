// pages/plugins/register.ts: the whole contract between a page and the shell. The registry finds this file by its name and
// its folder, so adding a page never edits a shared file.

import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.plugins',
  route: '/platform/plugins',
  permission: 'plugin:read',
  titleKey: 'nav.platform.plugins',
  load: () => import('./plugins-page.tsx'), // lazy: the page code is fetched only when the route opens
};
export default entry;
