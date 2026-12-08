export type InterpolateReport = { unknown: string[] };

/** Replace `{name}` tokens. Double braces escape a literal brace. Unknown tokens stay as written. */
export function interpolate(
  template: string,
  params: Record<string, string | number> = {},
  report?: InterpolateReport,
): string {
  const unknown: string[] = [];
  let i = 0;
  let out = '';
  while (i < template.length) {
    const ch = template[i];
    if (ch === '{' && template[i + 1] === '{') {
      out += '{';
      i += 2;
      continue;
    }
    if (ch === '}' && template[i + 1] === '}') {
      out += '}';
      i += 2;
      continue;
    }
    if (ch === '{') {
      const end = template.indexOf('}', i + 1);
      if (end === -1) {
        out += ch;
        i += 1;
        continue;
      }
      const name = template.slice(i + 1, end);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        if (Object.hasOwn(params, name)) {
          out += String(params[name]);
        } else {
          unknown.push(name);
          out += `{${name}}`;
        }
        i = end + 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  if (report) report.unknown.push(...unknown);
  return out;
}
