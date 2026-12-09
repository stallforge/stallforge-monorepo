import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.plugins.registries',
  route: '/platform/plugins/registries',
  permission: 'system:read',
  titleKey: 'nav.platform.plugins',
  load: () => import('./index.tsx'),
};
export default entry;
