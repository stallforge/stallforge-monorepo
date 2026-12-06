export function scan(
  text: string,
  options?: { capabilities?: string[]; allowRelative?: boolean; profile?: 'database-driver' | 'storage' },
): {
  errors: { line: number; column: number; rule: string; message: string }[];
  used_capabilities: string[];
  imports: string[];
};
