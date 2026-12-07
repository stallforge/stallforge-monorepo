declare module '#sdk/testkit' {
  export function baseManifest(extra?: Record<string, unknown>): Record<string, unknown>;
  export function makePluginDir(input: { manifest: Record<string, unknown>; files?: Record<string, string> }): string;
}
