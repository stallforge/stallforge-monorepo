// Typed bridge to the shared contrast helpers. Other admin sources import from here so the
// contracts .mjs module is not type-checked as part of the admin project.
import { checkAccent as check, nearestPassing as nearest } from '@stallforge/design-tokens/contrast';

export type ContrastCheck = {
  pair: string;
  theme: 'light' | 'dark';
  ratio: number;
  min: number;
  ok: boolean;
};

export function checkAccent(accent: string): { ok: boolean; checks: ContrastCheck[] } {
  return check(accent) as { ok: boolean; checks: ContrastCheck[] };
}

export function nearestPassing(accent: string): string | null {
  return nearest(accent) as string | null;
}
