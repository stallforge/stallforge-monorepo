const HEX = /^#([0-9a-f]{6})$/i;

const channel = (value) => {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

export function relativeLuminance(hex) {
  const match = HEX.exec(hex);
  if (match === null) throw new TypeError(`not a six-digit hex colour: ${String(hex)}`);
  const n = Number.parseInt(match[1], 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export function contrastRatio(a, b) {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

export const PAIRS = Object.freeze([
  { id: 'text-on-bg', fg: '--ds-text', bg: ['--ds-bg'], min: 4.5 },
  { id: 'text-on-panel', fg: '--ds-text', bg: ['--ds-bg-panel'], min: 4.5 },
  { id: 'muted-on-bg', fg: '--ds-text-muted', bg: ['--ds-bg'], min: 4.5 },
  { id: 'muted-on-panel', fg: '--ds-text-muted', bg: ['--ds-bg-panel'], min: 4.5 },
  { id: 'subtle-on-bg', fg: '--ds-text-subtle', bg: ['--ds-bg'], min: 4.5 },
  { id: 'subtle-on-panel', fg: '--ds-text-subtle', bg: ['--ds-bg-panel'], min: 4.5 },
  { id: 'subtle-on-hover', fg: '--ds-text-subtle', bg: ['--ds-bg-hover'], min: 4.5 },
  {
    id: 'border-control-on-surfaces',
    fg: '--ds-border-control',
    bg: ['--ds-bg', '--ds-bg-panel', '--ds-bg-hover', '--ds-bg-raised'],
    min: 3,
  },
  { id: 'on-accent-on-accent', fg: '--ds-on-accent', bg: ['--ds-accent'], min: 4.5 },
  { id: 'on-accent-on-accent-hover', fg: '--ds-on-accent', bg: ['--ds-accent-hover'], min: 4.5 },
  { id: 'accent-text-on-bg', fg: '--ds-accent-text', bg: ['--ds-bg'], min: 4.5 },
  { id: 'accent-text-on-panel', fg: '--ds-accent-text', bg: ['--ds-bg-panel'], min: 4.5 },
  { id: 'accent-text-on-hover', fg: '--ds-accent-text', bg: ['--ds-bg-hover'], min: 4.5 },
  { id: 'accent-text-on-tint', fg: '--ds-accent-text', bg: ['--ds-accent-tint'], min: 4.5 },
  { id: 'accent-boundary-on-bg', fg: '--ds-accent', bg: ['--ds-bg'], min: 3 },
  { id: 'success-on-bg', fg: '--ds-success', bg: ['--ds-bg'], min: 4.5 },
  { id: 'success-on-success-bg', fg: '--ds-success', bg: ['--ds-success-bg'], min: 4.5 },
  { id: 'warning-on-bg', fg: '--ds-warning', bg: ['--ds-bg'], min: 4.5 },
  { id: 'warning-on-warning-bg', fg: '--ds-warning', bg: ['--ds-warning-bg'], min: 4.5 },
  { id: 'danger-on-bg', fg: '--ds-danger', bg: ['--ds-bg'], min: 4.5 },
  { id: 'danger-on-danger-bg', fg: '--ds-danger', bg: ['--ds-danger-bg'], min: 4.5 },
  { id: 'on-danger-on-danger-fill', fg: '--ds-on-danger', bg: ['--ds-danger-fill'], min: 4.5 },
]);

export const ratios = (tokenMap) =>
  PAIRS.map((pair) => ({
    ...pair,
    ratio: Math.min(...pair.bg.map((bg) => contrastRatio(tokenMap[pair.fg], tokenMap[bg]))),
  }));

export const checkPairs = (tokenMap) => ratios(tokenMap).filter((row) => row.ratio < row.min);
