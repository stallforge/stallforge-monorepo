import { formatDate } from '../../i18n/format.ts';
import { Banner, Button, Skeleton, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import type { DirectoryRegistry } from './api.ts';
import { noticeOf, registryNoticeKeys } from './model.ts';

type Props = {
  registries: readonly DirectoryRegistry[];
  names: Readonly<Record<string, string>>;
  refreshing: ReadonlySet<string>;
  href: (route: string) => string;
  onRetry: (id: string) => void;
};

export function RegistryNotices({ registries, names, refreshing, href, onRetry }: Props) {
  const t = useT();
  const items = registries
    .map((registry) => ({ registry, notice: noticeOf(registry.state) }))
    .filter((item) => item.notice.kind !== 'ok');

  if (items.length === 0) return null;

  return (
    <Stack gap="2">
      {items.map(({ registry, notice }) => {
        const name = names[registry.id] ?? registry.id;
        if (notice.kind === 'checking' || refreshing.has(registry.id)) {
          return (
            <div key={registry.id}>
              <p>{t('ui.pluginsDirectory.notice.checking')}</p>
              <Skeleton label={t('ui.pluginsDirectory.notice.checking')} />
            </div>
          );
        }
        if (notice.kind === 'unreachable') {
          return (
            <Banner key={registry.id} title={t('ui.pluginsDirectory.notice.unreachable', { name })} tone="warning">
              <Button variant="secondary" onClick={() => onRetry(registry.id)}>
                {t('plugins.try_again')}
              </Button>
            </Banner>
          );
        }
        if (notice.kind === 'no_root_key') {
          return (
            <Banner
              key={registry.id}
              title={t('plugins.this_runtime_has_no_registry_root_key_so_it_cann')}
              tone="warning"
            >
              <a href={href('/docs/guides/registry-keys')}>{t('ui.pluginsDirectory.key_guide')}</a>
            </Banner>
          );
        }
        const keys = registryNoticeKeys(notice);
        const reason =
          notice.kind === 'unverifiable'
            ? notice.reasonKey === 'expired'
              ? t('ui.pluginsDirectory.reason.expired', {
                  date: notice.expiresAt ? formatDate(notice.expiresAt) : '',
                })
              : t(keys.reasonKey ?? 'ui.pluginsDirectory.reason.other')
            : '';
        return (
          <Banner key={registry.id} title={t(keys.titleKey)} tone="warning">
            {reason ? <p>{reason}</p> : null}
            {keys.bodyKey ? <p>{t(keys.bodyKey)}</p> : null}
          </Banner>
        );
      })}
    </Stack>
  );
}
