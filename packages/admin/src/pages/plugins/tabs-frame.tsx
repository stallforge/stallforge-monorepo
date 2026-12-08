import { type ReactNode, useState } from 'react';
import { Button, PageHeader, Stack } from '../../kit/index.ts';
import type { ApiClient } from '../../lib/api.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { UploadPanel } from '../plugins-review/upload-panel.tsx';
import { PluginBanners } from './banners.tsx';

export type PluginsTab = 'installed' | 'directory' | 'registries';

const TABS: { id: PluginsTab; path: string; labelKey: string }[] = [
  { id: 'installed', path: '/platform/plugins', labelKey: 'ui.plugins.tab.installed' },
  { id: 'directory', path: '/platform/plugins/directory', labelKey: 'ui.plugins.tab.directory' },
  { id: 'registries', path: '/platform/plugins/registries', labelKey: 'ui.plugins.tab.registries' },
];

const INSTALL_PERM = 'plugin:install';

type Props = {
  active: PluginsTab;
  href: (route: string) => string;
  go: (route: string) => void;
  api: ApiClient;
  signal: AbortSignal;
  restart: { recommended: boolean; old_versions: number } | null;
  /** Extra header actions; the Upload control is added when the member may install. */
  actions?: ReactNode;
  can?: (permission: string) => boolean;
  children: ReactNode;
};

export function PluginsFrame({ active, href, go, api, signal, restart, actions, can, children }: Props) {
  const t = useT();
  const label = useNavLabel();
  const title = label('nav.platform.plugins');
  const [uploadOpen, setUploadOpen] = useState(false);
  const mayInstall = can?.(INSTALL_PERM) === true;

  const headerActions = (
    <>
      {mayInstall ? (
        <Button variant="secondary" onClick={() => setUploadOpen(true)}>
          {t('ui.pluginsReview.upload_action')}
        </Button>
      ) : null}
      {actions}
    </>
  );

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader title={title} actions={headerActions} />
      </div>
      <PluginBanners api={api} signal={signal} href={href} restart={restart} />
      <div role="tablist" aria-label={t('ui.plugins.tabs_label')} className="ds-tabs-list">
        {TABS.map((tab) => {
          const current = tab.id === active;
          return (
            <a
              key={tab.id}
              role="tab"
              href={href(tab.path)}
              aria-selected={current}
              className="ds-tabs-tab"
              onClick={(event) => {
                event.preventDefault();
                go(tab.path);
              }}
            >
              {t(tab.labelKey)}
            </a>
          );
        })}
      </div>
      <div role="tabpanel">{children}</div>
      {mayInstall ? (
        <UploadPanel open={uploadOpen} onClose={() => setUploadOpen(false)} api={api} signal={signal} go={go} />
      ) : null}
    </Stack>
  );
}
