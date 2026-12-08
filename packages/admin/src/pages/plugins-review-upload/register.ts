import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.plugins.review.upload',
  route: '/platform/plugins/review/upload',
  permission: 'plugin:install',
  titleKey: 'nav.platform.plugins',
  load: () => import('./index.tsx'),
};
export default entry;
