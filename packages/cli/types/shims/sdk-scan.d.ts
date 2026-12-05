export function scan(
  text: string,
  options?: { capabilities?: string[]; allowRelative?: boolean },
): {
  errors: { line: number; column: number; rule: string; message: string }[];
  used_capabilities: string[];
  imports: string[];
};
