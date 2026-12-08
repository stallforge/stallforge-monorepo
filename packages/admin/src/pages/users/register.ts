import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';
import { PERMISSIONS } from '../permissions.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.users',
  route: '/platform/users',
  permission: PERMISSIONS.userRead,
  titleKey: 'nav.platform.users',
  load: () => import('./index.tsx'),
};
export default entry;
