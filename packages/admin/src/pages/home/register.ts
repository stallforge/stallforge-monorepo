import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'core.home',
  route: '/',
  titleKey: 'nav.home',
  load: () => import('./index.tsx'),
};

export default entry;
