import { useEffect, useState } from 'react';
import { Banner, Stack } from '../../kit/index.ts';
import type { ApiClient } from '../../lib/api.ts';
import { ApiError } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { loadUnreviewedSetting, type UnreviewedSetting } from './api.ts';

type RestartState = {
  recommended: boolean;
  old_versions: number;
};

type Props = {
  api: ApiClient;
  signal: AbortSignal;
  href: (route: string) => string;
  restart: RestartState | null;
};

/**
 * Restart and unreviewed-setting banners shared by all plugin tabs.
 * A 403 on the setting route is treated as "no banner".
 */
export function PluginBanners({ api, signal, href, restart }: Props) {
  const t = useT();
  const [setting, setSetting] = useState<UnreviewedSetting | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadUnreviewedSetting(api, signal)
      .then((value) => {
        if (!cancelled) setSetting(value);
      })
      .catch((error) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 403) setSetting(null);
        else setSetting(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, signal]);

  const banners = [];

  if (restart?.recommended) {
    banners.push(
      <Banner key="restart" title={t('ui.plugins.restart_banner', { n: restart.old_versions })} tone="warning">
        <a href="/docs/runtime/hot-activation">{t('plugins.how_to_restart')}</a>
      </Banner>,
    );
  }

  if (setting && !setting.available) {
    if (setting.reason === 'node_too_old' || setting.node_ok === false) {
      banners.push(
        <Banner
          key="unreviewed-node"
          title={t('plugins.unreviewed_plugins_need_node_25_or_later_this_in', {
            version: setting.node_version ?? '',
          })}
          tone="warning"
        />,
      );
    } else {
      banners.push(
        <Banner key="unreviewed-off" title={t('ui.plugins.unreviewed_off')} tone="warning">
          <a href={href('/platform/settings')}>{t('plugins.open_settings')}</a>
        </Banner>,
      );
    }
  }

  if (banners.length === 0) return null;
  return <Stack gap="2">{banners}</Stack>;
}
