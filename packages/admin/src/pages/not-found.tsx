import { Button, Stack } from '../kit/index.ts';
import type { NavEntry } from '../shell/nav-model.ts';
import { useT } from '../shell/use-t.ts';

// VERIFY: the copy deck has no admin not-found text; `generic.not_found_title` and `generic.not_found_body` need rows before this ships.
export function NotFound({ home, onGo }: { home: NavEntry | null; onGo: (route: string) => void }) {
  const t = useT();
  return (
    <Stack gap="4">
      <h1 data-page-heading tabIndex={-1}>
        {t('generic.not_found_title')}
      </h1>
      <p>{t('generic.not_found_body')}</p>
      {home === null ? null : (
        <Button variant="primary" onClick={() => onGo(home.route)}>
          {t('generic.go_home')}
        </Button>
      )}
    </Stack>
  );
}
