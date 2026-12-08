// @ts-nocheck
const HEX = /^#[0-9a-fA-F]{6}$/;
export function parseHex(hex) {
  if (typeof hex !== 'string' || !HEX.test(hex)) throw new TypeError('color must be #rrggbb');
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
}
const toHex = (rgb) =>
  `#${rgb
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
    .toUpperCase()}`;
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function relativeLuminance(hex) {
  const [r, g, b] = parseHex(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(foreground, background) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function toOklch(hex) {
  const [r, g, b] = parseHex(hex).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: Math.atan2(B, A) };
}
function fromOklab(L, A, B) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
const inGamut = (rgb) => rgb.every((c) => c >= -1e-6 && c <= 1 + 1e-6);
/** Back to #rrggbb. Chroma is reduced until the color fits the sRGB range; hue and lightness stay. */
export function fromOklch({ l, c, h }) {
  let rgb = fromOklab(l, c * Math.cos(h), c * Math.sin(h));
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(fromOklab(l, mid * Math.cos(h), mid * Math.sin(h)))) lo = mid;
      else hi = mid;
    }
    rgb = fromOklab(l, lo * Math.cos(h), lo * Math.sin(h));
  }
  return toHex(rgb.map((c2) => gamma(Math.min(1, Math.max(0, c2)))));
}

/** The derivation the stylesheet performs with relative colors, written once so the server can check the result. */
export function deriveAccent(base) {
  const { l, c, h } = toOklch(base);
  return {
    light: {
      accent: fromOklch({ l: Math.min(l, 0.55), c, h }),
      accentText: fromOklch({ l: Math.min(l, 0.48), c, h }),
      onAccent: '#FFFFFF',
    },
    dark: {
      accent: fromOklch({ l: Math.max(l, 0.68), c, h }),
      accentText: fromOklch({ l: Math.max(l, 0.78), c, h }),
      onAccent: '#0B1A28',
    },
  };
}
export const identityDerive = (base) => ({
  light: { accent: base, accentText: base, onAccent: '#FFFFFF' },
  dark: { accent: base, accentText: base, onAccent: '#0B1A28' },
});

export const SURFACES = Object.freeze({
  light: { bg: '#FFFFFF', panel: '#F5F5F3', hover: '#EBEBE8' },
  dark: { bg: '#121211', panel: '#1A1A19', hover: '#262625' },
});

export function checkAccent(base, { surfaces = SURFACES, derive = deriveAccent } = {}) {
  const derived = derive(base);
  const checks = [];
  for (const theme of ['light', 'dark']) {
    const d = derived[theme];
    const add = (pair, fg, bg, min) => {
      const ratio = Math.round(contrastRatio(fg, bg) * 100) / 100;
      checks.push({ pair, theme, ratio, min, ok: ratio >= min });
    };
    add('on-accent-on-accent', d.onAccent, d.accent, 4.5);
    for (const [name, bg] of Object.entries(surfaces[theme])) {
      add(`accent-text-on-${name}`, d.accentText, bg, 4.5);
      add(`focus-on-${name}`, d.accentText, bg, 3);
    }
  }
  return { ok: checks.every((c) => c.ok), checks };
}

/** The nearest color that passes: same chroma and hue, lightness moved in small steps in either direction. Returns null when none passes. */
export function nearestPassing(base, options = {}) {
  if (checkAccent(base, options).ok) return base.toUpperCase();
  const { l, c, h } = toOklch(base);
  for (let step = 1; step <= 100; step++) {
    for (const sign of [-1, 1]) {
      const candidate = fromOklch({ l: Math.min(1, Math.max(0, l + sign * step * 0.005)), c, h });
      if (checkAccent(candidate, options).ok) return candidate;
    }
  }
  return null;
}
