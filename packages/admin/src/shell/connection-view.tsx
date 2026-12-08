import { useState } from 'react';
import { Banner, Button, Stack } from '../kit/index.ts';
import type { BootResult } from './boot.ts';
import type { ConnState } from './connection.ts';
import { useT } from './use-t.ts';

type Failure = Extract<
  BootResult,
  {
    kind:
      | 'config-missing'
      | 'unreachable'
      | 'wrong-server'
      | 'origin-not-allowed'
      | 'setup-incomplete'
      | 'version-mismatch';
  }
>;

/** The full-page states of the boot sequence. Every one has a Try again or an Open setup page action. */
export function BootFailureView({
  result,
  host,
  origin,
  setupUrl,
  onRetry,
}: {
  result: Failure;
  host: string;
  origin: string;
  setupUrl: string;
  onRetry: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  switch (result.kind) {
    case 'origin-not-allowed':
      return (
        <Stack gap="4">
          <h1 data-page-heading tabIndex={-1}>
            {t('connection.origin_title')}
          </h1>
          <p>{t('connection.origin_body', { host, origin })}</p>
          <Button
            onClick={() => {
              void navigator.clipboard.writeText(origin).then(() => setCopied(true));
            }}
          >
            {t('connection.copy_origin')}
          </Button>
          <Button variant="primary" onClick={onRetry}>
            {t('generic.try_again')}
          </Button>
          <p role="status">{copied ? t('connection.origin_copied') : ''}</p>
        </Stack>
      );
    case 'setup-incomplete':
      return (
        <Stack gap="4">
          <h1 data-page-heading tabIndex={-1}>
            {t('connection.setup_title')}
          </h1>
          <p>{t('connection.setup_body')}</p>
          <a className="ds-button" data-variant="primary" href={setupUrl}>
            {t('connection.setup_open')}
          </a>
        </Stack>
      );
    case 'version-mismatch':
      return (
        <Stack gap="4">
          <h1 data-page-heading tabIndex={-1}>
            {t('connection.version_title')}
          </h1>
          <p>{t('connection.version_body', { range: result.supported.join(', '), version: result.reported })}</p>
          <Button variant="primary" onClick={onRetry}>
            {t('generic.try_again')}
          </Button>
        </Stack>
      );
    default: // config-missing, unreachable and wrong-server all read as "we cannot reach the API" with the checklist
      return (
        <Stack gap="4">
          <h1 data-page-heading tabIndex={-1}>
            {t('connection.unreachable_title')}
          </h1>
          <p>{t('connection.unreachable_body', { host })}</p>
          <h2>{t('connection.what_to_check')}</h2>
          <ul>
            <li>{t('connection.check_config')}</li>
            <li>{t('connection.check_running')}</li>
            <li>{t('connection.check_csp', { host })}</li>
          </ul>
          <Button variant="primary" onClick={onRetry}>
            {t('generic.try_again')}
          </Button>
        </Stack>
      );
  }
}

/** The banner above the page: lost connection with a countdown, or the offline text. The restored toast is shown by the shell. */
export function ConnectionBanner({ conn, onRetryNow }: { conn: ConnState; onRetryNow: () => void }) {
  const t = useT();
  if (conn.status === 'online') return null;
  if (conn.status === 'offline') return <Banner tone="warning" title={t('generic.offline')} />;
  return (
    <Banner tone="warning" title={t('connection.lost', { seconds: Math.ceil(conn.delayMs / 1000) })}>
      <Button onClick={onRetryNow}>{t('connection.retry_now')}</Button>
    </Banner>
  );
}
// VERIFY: the kit `Banner` takes `tone`, `title`, `action` and a `role` override as sketched here; confirm against the kit when it lands. The two version-notice and wrong-server copy rows are not in the deck: wrong-server reuses the unreachable text on purpose (nothing is revealed about what answered).
