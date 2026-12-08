declare module '#sdk/testkit' {
  export function makePluginDir(input: { manifest: Record<string, unknown>; files?: Record<string, string> }): string;
}
