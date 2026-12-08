import { Button, Stack } from '../kit/index.ts';
import type { NavEntry } from '../shell/nav-model.ts';
import { useT } from '../shell/use-t.ts';

export function Forbidden({
  permission,
  home,
  onGo,
}: {
  permission: string;
  home: NavEntry | null;
  onGo: (route: string) => void;
}) {
  const t = useT();
  return (
    <Stack gap="4">
      <h1 data-page-heading tabIndex={-1}>
        {t('generic.forbidden_title')}
      </h1>
      <p>{t('generic.forbidden_body', { permission })}</p>
      {home === null ? null : (
        <Button variant="primary" onClick={() => onGo(home.route)}>
          {t('generic.go_home')}
        </Button>
      )}
    </Stack>
  );
}
