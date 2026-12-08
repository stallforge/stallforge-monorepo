import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'modules.view',
  route: '/modules/:plugin/:id',
  titleKey: 'nav.modules.view',
  load: () => import('./index.tsx'),
};

export default entry;
