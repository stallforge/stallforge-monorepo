import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entries: PageEntry<PageComponent>[] = [
  {
    id: 'screens.view',
    route: '/screens/:plugin/:id',
    titleKey: 'nav.screens.view',
    load: () => import('./index.tsx'),
  },
  {
    id: 'screens.sell',
    route: '/sell/:plugin/:id',
    titleKey: 'nav.screens.view',
    load: () => import('./index.tsx'),
  },
  {
    id: 'screens.plugin',
    route: '/plugins/:plugin/:id',
    titleKey: 'nav.screens.view',
    load: () => import('./index.tsx'),
  },
];

export default entries;
