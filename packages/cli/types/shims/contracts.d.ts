export const SLOTS: {
  slots: { name: string; mode: string; handlers?: string[] | null; scope?: string | null }[];
};
export function sdkSatisfies(range: string, version: string): boolean;
export function explainRange(range: string, version: string): string;
export function validateManifestText(text: string): {
  ok: boolean;
  errors: string[];
  // Shim for checkJs only; real contracts types are richer.
  // biome-ignore lint/suspicious/noExplicitAny: checkJs shim for sibling contracts surface
  manifest?: any;
};
// biome-ignore lint/suspicious/noExplicitAny: checkJs shim for sibling contracts surface
export function getShape(slot: string): any;
// biome-ignore lint/suspicious/noExplicitAny: checkJs shim for sibling contracts surface
export function exampleOf(slot: string, handler: string): any;
export const brand: {
  displayName: string;
  slug: string;
  packageScope: string;
  cliName: string;
};
// biome-ignore lint/suspicious/noExplicitAny: checkJs shim for sibling contracts surface
export function validateAdminModules(input: any): any;
// biome-ignore lint/suspicious/noExplicitAny: checkJs shim for sibling contracts surface
export function describeProblems(problems: any, maxBytes?: number): string[];
