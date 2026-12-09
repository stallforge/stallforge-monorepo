import { Button, Kbd, Menu } from '../kit/index.ts';
import type { ConnState } from './connection.ts';
import { isApple } from './keymap.ts';
import { useT } from './use-t.ts';

export type TopbarProps = {
  adminTitle: string;
  storeName: string;
  host: string;
  docsUrl: string;
  email: string;
  conn: ConnState;
  platform: string;
  /** True when the signed-in member may open the page with this route id. The identity menu lists only what they may open. */
  canOpen: (routeId: string) => boolean;
  onGo: (route: string) => void;
  onSignOut: () => void;
  onOpenPalette: () => void;
  onOpenHelp: () => void;
};

export function Topbar(p: TopbarProps) {
  const t = useT();
  const mod = isApple(p.platform) ? 'Cmd' : 'Ctrl';
  const status =
    p.conn.status === 'online'
      ? t('connection.status_connected')
      : p.conn.status === 'retrying'
        ? t('connection.status_reconnecting')
        : t('connection.status_offline');
  return (
    <header className="ds-topbar">
      <div className="ds-topbar-brand">
        <span className="ds-topbar-title">
          {p.storeName} <span className="ds-sr-only">{p.adminTitle}</span>
        </span>
      </div>
      <div className="ds-topbar-search">
        <Button
          variant="secondary"
          onClick={p.onOpenPalette}
          aria-keyshortcuts={`${isApple(p.platform) ? 'Meta' : 'Control'}+K`}
        >
          {t('shell.search_or_jump')} <Kbd>{mod}+K</Kbd>
        </Button>
      </div>
      <div className="ds-topbar-meta">
        <span className="ds-conn-chip" data-status={p.conn.status}>
          <span className="ds-conn-chip-host">{p.host}</span>
          <span className="ds-conn-chip-status">{status}</span>
        </span>
        <Menu
          label={t('shell.help_menu')}
          trigger={<Button variant="ghost">{t('shell.help_menu')}</Button>}
          items={[
            {
              id: 'docs',
              label: t('shell.help_docs'),
              onSelect: () => {
                window.open(p.docsUrl, '_blank', 'noopener,noreferrer');
              },
            },
            { id: 'shortcuts', label: t('shell.help_shortcuts'), onSelect: p.onOpenHelp },
          ]}
        />
        <Menu
          label={p.email}
          trigger={<Button variant="ghost">{p.email}</Button>}
          items={[
            ...(p.canOpen('account.security')
              ? [{ id: 'security', label: t('shell.user_security'), onSelect: () => p.onGo('/account/security') }]
              : []),
            ...(p.canOpen('account.preferences')
              ? [
                  {
                    id: 'preferences',
                    label: t('shell.user_preferences'),
                    onSelect: () => p.onGo('/account/preferences'),
                  },
                ]
              : []),
            { id: 'sign-out', label: t('shell.user_sign_out'), onSelect: p.onSignOut },
          ]}
        />
      </div>
    </header>
  );
}
