import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.screens.editor',
  route: '/platform/screens/:key',
  permission: 'screen:read',
  titleKey: 'nav.platform.screens',
  load: () => import('./index.tsx'),
};

export default entry;
