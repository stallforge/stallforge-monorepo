import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';
import { PERMISSIONS } from '../permissions.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.audit',
  route: '/platform/audit',
  permission: PERMISSIONS.auditRead,
  titleKey: 'nav.platform.audit',
  load: () => import('./index.tsx'),
};
export default entry;
