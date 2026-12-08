import type { ReactNode, SVGProps } from 'react';

const NAMES = [
  'check',
  'chevron-down',
  'chevron-up',
  'close',
  'copy',
  'download',
  'error',
  'home',
  'menu',
  'more',
  'search',
  'settings',
  'warning',
] as const;

export type IconName = (typeof NAMES)[number];

const PATHS: Record<IconName, ReactNode> = {
  check: <path d="M4 12l4 4 8-10" fill="none" stroke="currentColor" strokeWidth="2" />,
  'chevron-down': <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" />,
  'chevron-up': <path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2" />,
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
  home: <path d="M4 11l8-7 8 7v8H4z" fill="none" stroke="currentColor" strokeWidth="2" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="2" />,
  more: (
    <>
      <circle cx="6" cy="12" r="1.5" fill="currentColor" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
      <circle cx="18" cy="12" r="1.5" fill="currentColor" />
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

export const ICON_NAMES = NAMES;
