import { useState } from 'react';
import { Icon, resolveNavIcon } from '../kit/icon.tsx';
import type { NavGroup } from './nav-model.ts';
import { useNavLabel, useT } from './use-t.ts';

const OPEN_KEY = 'admin.nav.closed-groups';

/** The group open state is remembered in the browser (section on navigation). Stored as the list of closed groups, so a new group starts open. */
function readClosed(storage: Pick<Storage, 'getItem'>): string[] {
  try {
    const v: unknown = JSON.parse(storage.getItem(OPEN_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function Sidebar({
  groups,
  currentRoute,
  base,
  onGo,
}: {
  groups: readonly NavGroup[];
  currentRoute: string;
  base: string;
  onGo: (route: string) => void;
}) {
  const t = useT();
  const label = useNavLabel();
  const [closed, setClosed] = useState(() => readClosed(localStorage));
  const toggle = (id: string) =>
    setClosed((now) => {
      const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* a blocked store only loses the memory */
      }
      return next;
    });
  return (
    <nav className="ds-sidebar" aria-label={t('shell.nav_label')} id="main-navigation">
      {groups.map((group) => {
        const single = group.id === 'home';
        const open = !closed.includes(group.id);
        return (
          <section key={group.id} className="ds-nav-section">
            {single ? null : (
              <button
                type="button"
                className="ds-nav-group-trigger"
                aria-expanded={open}
                aria-controls={`nav-${group.id}`}
                onClick={() => toggle(group.id)}
              >
                {label(group.titleKey)}
              </button>
            )}
            <ul id={`nav-${group.id}`} className="ds-nav-list" hidden={!open && !single}>
              {group.items.map((item) => {
                const iconName = resolveNavIcon(item.icon);
                const text = label(item.title_key);
                return (
                  <li key={item.id}>
                    {item.available ? (
                      <a
                        className="ds-nav-item"
                        href={`${base}${item.route}`}
                        aria-current={item.route === currentRoute ? 'page' : undefined}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          onGo(item.route);
                        }}
                      >
                        <Icon name={iconName} decorative />
                        <span className="ds-nav-item-label">{text}</span>
                      </a>
                    ) : (
                      <span className="ds-nav-item" aria-disabled="true" title={t('nav.unavailable')}>
                        <Icon name={iconName} decorative />
                        <span className="ds-nav-item-label">
                          {text} <span className="ds-sr-only">{t('nav.unavailable')}</span>
                        </span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}
// This is the one place the admin uses local storage, and it holds only the closed group ids, never a token.
// VERIFY: nav `title_key` values are copy keys for core items; a plugin item's key comes from the plugin pack (the shell merges packs before it renders).
