export type Branding = { product_name: string; accent: string; logo_url: string | null };
export const DEFAULT_BRANDING: Branding = { product_name: 'Store admin', accent: '#245B8A', logo_url: null };

const HEX = /^#[0-9a-fA-F]{6}$/;
/** Keeps only values the server would have accepted, so a bad answer falls back instead of reaching the page. */
export function sanitizeBranding(input: unknown): Branding {
  if (typeof input !== 'object' || input === null) return DEFAULT_BRANDING;
  const b = input as Record<string, unknown>;
  const name =
    typeof b.product_name === 'string' &&
    b.product_name.trim() !== '' &&
    b.product_name.length <= 60 &&
    !/[<>]/.test(b.product_name)
      ? b.product_name.trim()
      : DEFAULT_BRANDING.product_name;
  const accent = typeof b.accent === 'string' && HEX.test(b.accent) ? b.accent.toUpperCase() : DEFAULT_BRANDING.accent;
  const logo =
    typeof b.logo_url === 'string' &&
    (b.logo_url.startsWith('/') || b.logo_url.startsWith('https://')) &&
    !b.logo_url.startsWith('//')
      ? b.logo_url
      : null;
  return { product_name: name, accent, logo_url: logo };
}

type RootLike = {
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): string };
  dataset: Record<string, string | undefined>;
};

/** Property writes only. A style attribute or a style element would be blocked by the content security policy. */
export function applyBranding(root: RootLike, branding: Branding): void {
  if (branding.accent.toUpperCase() === DEFAULT_BRANDING.accent) root.style.removeProperty('--ds-accent-base');
  else root.style.setProperty('--ds-accent-base', branding.accent);
}

export function applyAppearance(
  root: RootLike,
  appearance: { theme: 'system' | 'light' | 'dark'; density: 'comfortable' | 'compact' },
): void {
  if (appearance.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = appearance.theme;
  root.dataset.density = appearance.density;
}

/** Alt text rule: when the product name is shown next to the logo the image is decorative, otherwise the name is the alt. */
export const logoAlt = (nameShownBeside: boolean, name: string): string => (nameShownBeside ? '' : name);
