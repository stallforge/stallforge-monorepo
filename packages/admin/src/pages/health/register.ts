import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';
import { PERMISSIONS } from '../permissions.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.health',
  route: '/platform/health',
  permission: PERMISSIONS.healthRead,
  titleKey: 'nav.platform.health',
  load: () => import('./index.tsx'),
};
export default entry;
