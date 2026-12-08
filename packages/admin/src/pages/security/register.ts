import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';

const entry: PageEntry<PageComponent> = {
  id: 'account.security',
  route: '/account/security',
  titleKey: 'nav.account.security',
  load: () => import('./index.tsx'),
};
export default entry;
