interface ImportMeta {
  readonly glob: (
    pattern: string,
  ) => Record<string, () => Promise<{ default: Record<string, string> } | Record<string, string>>>;
}
