import type { PageComponent } from '../../shell/routes.ts';
import type { PageEntry } from '../build-registry.ts';
import { paletteEntries, readGroups } from './list.ts';

const entries: PageEntry<PageComponent>[] = [
  {
    id: 'core.settings',
    route: '/platform/settings',
    permission: 'setting:read',
    titleKey: 'nav.platform.settings',
    load: () => import('./index.tsx'),
    palette: async ({ api, can, t, label, signal }) => {
      if (!can('setting:read')) return [];
      const groups = readGroups(await api.get('/api/admin/settings-form', { signal }), (key, owner) =>
        key === '' ? owner : label(key),
      );
      return paletteEntries(groups, true, (title) => t('settings.palette_entry', { name: title }));
    },
  },
  {
    id: 'core.settings.group',
    route: '/platform/settings/:owner',
    permission: 'setting:read',
    titleKey: 'settings.title',
    load: () => import('./plugin-settings.tsx'),
  },
];
export default entries;
