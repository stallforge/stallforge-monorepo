export const SLOTS: {
  slots: {
    name: string;
    mode: string;
    handlers?: string[] | null;
    scope?: string | null;
  }[];
};
export function validateManifestText(text: string): {
  ok: boolean;
  errors: string[];
  // biome-ignore lint/suspicious/noExplicitAny: checkJs shim for sibling contracts surface
  manifest?: any;
};
