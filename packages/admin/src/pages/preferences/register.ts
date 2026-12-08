import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'account.preferences',
  route: '/account/preferences',
  titleKey: 'nav.account.preferences',
  load: () => import('./index.tsx'),
};
export default entry;
