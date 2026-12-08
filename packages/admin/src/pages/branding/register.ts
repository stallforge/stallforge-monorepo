import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.branding',
  route: '/platform/branding',
  permission: 'setting:write',
  titleKey: 'nav.platform.branding',
  load: () => import('./index.tsx'),
};
export default entry;
