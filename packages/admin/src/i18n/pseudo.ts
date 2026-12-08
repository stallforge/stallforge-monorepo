const MAP: Record<string, string> = {
  a: 'á',
  b: 'β',
  c: 'ç',
  d: 'δ',
  e: 'é',
  f: 'ƒ',
  g: 'ĝ',
  h: 'ĥ',
  i: 'í',
  j: 'ĵ',
  k: 'ķ',
  l: 'ĺ',
  m: 'ḿ',
  n: 'ñ',
  o: 'ó',
  p: 'ρ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ţ',
  u: 'ú',
  v: 'ṽ',
  w: 'ŵ',
  x: 'χ',
  y: 'ý',
  z: 'ž',
  A: 'Á',
  B: 'Β',
  C: 'Ç',
  D: 'Δ',
  E: 'É',
  F: 'Ƒ',
  G: 'Ĝ',
  H: 'Ĥ',
  I: 'Í',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ĺ',
  M: 'Ḿ',
  N: 'Ñ',
  O: 'Ó',
  P: 'Ρ',
  Q: 'Ǫ',
  R: 'Ŕ',
  S: 'Š',
  T: 'Ţ',
  U: 'Ú',
  V: 'Ṽ',
  W: 'Ŵ',
  X: 'Χ',
  Y: 'Ý',
  Z: 'Ž',
};

const FILLER = '·';

function accent(ch: string): string {
  return MAP[ch] ?? ch;
}

/** Accent letters, expand to about 140 percent, wrap with brackets; keep `{param}` and braces intact. */
export function pseudoLocalize(text: string): string {
  if (text === '') return '[]';
  let i = 0;
  let body = '';
  while (i < text.length) {
    if (text[i] === '{' && text[i + 1] === '{') {
      body += '{{';
      i += 2;
      continue;
    }
    if (text[i] === '}' && text[i + 1] === '}') {
      body += '}}';
      i += 2;
      continue;
    }
    if (text[i] === '{') {
      const end = text.indexOf('}', i + 1);
      if (end !== -1) {
        const name = text.slice(i + 1, end);
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          body += `{${name}}`;
          i = end + 1;
          continue;
        }
      }
    }
    body += accent(text[i] ?? '');
    i += 1;
  }
  const target = Math.ceil(text.length * 1.4);
  while (body.length < target) body += FILLER;
  return `[${body}]`;
}

export function pseudoPack(pack: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(pack)) {
    out[key] = pseudoLocalize(value);
  }
  return out;
}
