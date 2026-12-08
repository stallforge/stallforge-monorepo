interface ImportMeta {
  readonly glob: {
    (pattern: string): Record<string, () => Promise<{ default: Record<string, string> } | Record<string, string>>>;
    <T = unknown>(pattern: string, options: { eager: true }): Record<string, T>;
    <T = unknown>(pattern: string, options?: { eager?: boolean }): Record<string, () => Promise<T>>;
  };
}
