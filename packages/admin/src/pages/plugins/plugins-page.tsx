import { PageHeader, Stack } from '../../kit/index.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';

/** Placeholder until the plugins page plan lands. */
export default function PluginsPage(_props: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const title = label('nav.platform.plugins');
  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader title={title} />
      </div>
      <p>{t('generic.loading', { thing: title })}</p>
    </Stack>
  );
}
