import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';
import { PERMISSIONS } from '../permissions.ts';

const entries: PageEntry<PageComponent>[] = [
  {
    id: 'core.roles',
    route: '/platform/roles',
    permission: PERMISSIONS.roleRead,
    titleKey: 'nav.platform.roles',
    load: () => import('./index.tsx'),
  },
  {
    id: 'core.roles.edit',
    route: '/platform/roles/:roleId',
    permission: PERMISSIONS.roleRead,
    titleKey: 'roles.edit_title',
    load: () => import('./role-editor.tsx'),
  },
];
export default entries;
