import type { ReactNode, SVGProps } from 'react';
import type { IconName } from './icon-names.ts';

export type { IconName } from './icon-names.ts';
export { ICON_NAMES, resolveNavIcon } from './icon-names.ts';

const PATHS: Record<IconName, ReactNode> = {
  check: <path d="M4 12l4 4 8-10" fill="none" stroke="currentColor" strokeWidth="2" />,
  'chevron-down': <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" />,
  'chevron-up': <path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2" />,
  circle: <circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" strokeWidth="2" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M12 7v5l3 2" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" />,
  copy: (
    <>
      <rect x="8" y="8" width="10" height="10" rx="1" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M6 16V6h10" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  download: <path d="M12 4v10m0 0l-4-4m4 4l4-4M5 18h14" fill="none" stroke="currentColor" strokeWidth="2" />,
  error: (
    <>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M12 8v5M12 16h.01" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  heart: (
    <path
      d="M12 20s-7-4.5-7-10a4 4 0 017-2.5A4 4 0 0119 10c0 5.5-7 10-7 10z"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    />
  ),
  home: <path d="M4 11l8-7 8 7v8H4z" fill="none" stroke="currentColor" strokeWidth="2" />,
  layout: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="1" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M4 10h16M10 10v10" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="2" />,
  more: (
    <>
      <circle cx="6" cy="12" r="1.5" fill="currentColor" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
      <circle cx="18" cy="12" r="1.5" fill="currentColor" />
    </>
  ),
  palette: (
    <>
      <path
        d="M12 4a8 8 0 108 8c0-1.5-1.2-2.5-2.5-2.5H15a2.5 2.5 0 01-2.5-2.5V7A3 3 0 0012 4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <circle cx="8.5" cy="10" r="1" fill="currentColor" />
      <circle cx="9.5" cy="14.5" r="1" fill="currentColor" />
      <circle cx="13.5" cy="15.5" r="1" fill="currentColor" />
    </>
  ),
  puzzle: (
    <path
      d="M10 4h4v2.5a1.5 1.5 0 003 0V4h3v4h-2.5a1.5 1.5 0 000 3H20v3h-4v-2.5a1.5 1.5 0 00-3 0V14H9v-3H6.5a1.5 1.5 0 010-3H9V4h1z"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    />
  ),
  scroll: (
    <>
      <path d="M7 5h9a2 2 0 012 2v12H9a2 2 0 01-2-2V5z" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M7 17H5a2 2 0 01-2-2V7" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M10 9h6M10 13h4" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M16 16l4 4" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
      <path
        d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4l1.4-1.4M17 7l1.4-1.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
    </>
  ),
  shield: (
    <path d="M12 3l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z" fill="none" stroke="currentColor" strokeWidth="2" />
  ),
  users: (
    <>
      <circle cx="9" cy="9" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M3 19c0-3 2.5-5 6-5" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="16" cy="10" r="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M21 19c0-2.5-2-4-5-4" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  warning: (
    <>
      <path d="M12 4l9 16H3z" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M12 10v4M12 16h.01" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
};

export type IconProps = {
  name: IconName;
  label?: string;
  decorative?: boolean;
} & Omit<SVGProps<SVGSVGElement>, 'children' | 'className' | 'style'>;

export function Icon({ name, label, decorative = false, ...rest }: IconProps) {
  const titled = !decorative && label !== undefined;
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      className="ds-icon"
      aria-hidden={titled ? undefined : true}
      role={titled ? 'img' : undefined}
      aria-label={titled ? label : undefined}
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}
