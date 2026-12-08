import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';
import { PERMISSIONS } from '../permissions.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.jobs',
  route: '/platform/jobs',
  permission: PERMISSIONS.jobRead,
  titleKey: 'nav.platform.jobs',
  load: () => import('./index.tsx'),
};
export default entry;
