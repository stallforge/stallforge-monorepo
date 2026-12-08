import { checkAccent, nearestPassing } from '../../brand/contrast.ts';

export type BrandingForm = { product_name: string; accent: string; logo_url: string };
export type Check = { pair: string; theme: 'light' | 'dark'; ratio: number; min: number; ok: boolean };

const HEX = /^#[0-9a-fA-F]{6}$/;
export const isHex = (value: string): boolean => HEX.test(value);

export function localChecks(accent: string): { ok: boolean; checks: Check[]; nearest: string | null } {
  if (!isHex(accent)) return { ok: false, checks: [], nearest: null };
  const verdict = checkAccent(accent);
  return { ok: verdict.ok, checks: verdict.checks, nearest: verdict.ok ? null : nearestPassing(accent) };
}

/** Save needs a valid hex, a passing server check for this exact accent, and a form that differs from what is stored. */
export function canSave(
  form: BrandingForm,
  stored: BrandingForm,
  serverOk: { accent: string; ok: boolean } | null,
): boolean {
  if (!isHex(form.accent)) return false;
  if (serverOk === null || serverOk.accent.toUpperCase() !== form.accent.toUpperCase() || !serverOk.ok) return false;
  return (
    form.product_name.trim() !== '' &&
    (form.product_name !== stored.product_name ||
      form.accent.toUpperCase() !== stored.accent.toUpperCase() ||
      form.logo_url !== stored.logo_url)
  );
}

/** One row per failing pair for the contrast message; the page fills `{pair}` and `{mode}` from these. */
export const failingRows = (checks: readonly Check[]): Check[] => checks.filter((c) => !c.ok);
