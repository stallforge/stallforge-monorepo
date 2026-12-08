// Maps JSON Pointers to 1-based line and column in the original screen text.
const TOKEN_CAP = 100_000;
const FORBIDDEN = Object.freeze({ line: 1, column: 1 });

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function decodePointer(pointer) {
  if (pointer === '' || pointer === undefined || pointer === null) return [];
  const raw = String(pointer);
  if (raw !== '' && !raw.startsWith('/')) throw new TypeError('JSON Pointer must start with /');
  return raw
    .split('/')
    .slice(1)
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function encodePart(part) {
  return String(part).replaceAll('~', '~0').replaceAll('/', '~1');
}

function offsetToLineColumn(text, offset) {
  let line = 1;
  let column = 1;
  const end = Math.max(0, Math.min(offset, text.length));
  for (let i = 0; i < end; i += 1) {
    const ch = text[i];
    if (ch === '\r') {
      line += 1;
      column = 1;
      if (text[i + 1] === '\n') i += 1;
    } else if (ch === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function buildIndex(source) {
  const text = stripBom(source);
  /** @type {Map<string, number>} */
  const starts = new Map();
  let i = 0;
  let tokens = 0;

  const fail = (message, at = i) => ({
    problems: [{ path: '', ...offsetToLineColumn(text, at), message }],
  });

  const skipWs = () => {
    while (i < text.length) {
      const ch = text[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') i += 1;
      else break;
    }
  };

  const bump = () => {
    tokens += 1;
    if (tokens > TOKEN_CAP) throw new Error('json text has too many tokens');
  };

  const parseString = () => {
    bump();
    const start = i;
    if (text[i] !== '"') throw new Error('expected string');
    i += 1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return { start, value: JSON.parse(text.slice(start, i)) };
      }
      i += 1;
    }
    throw new Error('unterminated string');
  };

  const parseValue = (pointer) => {
    skipWs();
    const start = i;
    starts.set(pointer, start);
    const ch = text[i];
    if (ch === '"') {
      parseString();
      return;
    }
    if (ch === '{') {
      bump();
      i += 1;
      skipWs();
      if (text[i] === '}') {
        i += 1;
        return;
      }
      for (;;) {
        skipWs();
        const key = parseString();
        const child = `${pointer}/${encodePart(key.value)}`;
        starts.set(`${child}#key`, key.start);
        skipWs();
        if (text[i] !== ':') throw new Error('expected colon');
        i += 1;
        parseValue(child);
        skipWs();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === '}') {
          i += 1;
          return;
        }
        throw new Error('expected comma or closing brace');
      }
    }
    if (ch === '[') {
      bump();
      i += 1;
      skipWs();
      if (text[i] === ']') {
        i += 1;
        return;
      }
      let index = 0;
      for (;;) {
        parseValue(`${pointer}/${index}`);
        index += 1;
        skipWs();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === ']') {
          i += 1;
          return;
        }
        throw new Error('expected comma or closing bracket');
      }
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      bump();
      const begin = i;
      if (text[i] === '-') i += 1;
      while (i < text.length && text[i] >= '0' && text[i] <= '9') i += 1;
      if (text[i] === '.') {
        i += 1;
        while (i < text.length && text[i] >= '0' && text[i] <= '9') i += 1;
      }
      if (text[i] === 'e' || text[i] === 'E') {
        i += 1;
        if (text[i] === '+' || text[i] === '-') i += 1;
        while (i < text.length && text[i] >= '0' && text[i] <= '9') i += 1;
      }
      if (begin === i || (text[begin] === '-' && begin + 1 === i)) throw new Error('invalid number');
      return;
    }
    for (const lit of ['true', 'false', 'null']) {
      if (text.startsWith(lit, i)) {
        bump();
        i += lit.length;
        return;
      }
    }
    throw new Error('unexpected token');
  };

  try {
    skipWs();
    if (i >= text.length) return fail('empty json text', 0);
    parseValue('');
    skipWs();
    if (i < text.length) return fail('trailing characters after json value', i);
    return { text, starts };
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'invalid json', i);
  }
}

/** @returns {{ line: number, column: number }} */
export function locateJsonPath(text, pointer) {
  if (typeof text !== 'string') return { ...FORBIDDEN };
  const built = buildIndex(text);
  if (built.problems) return { line: built.problems[0].line, column: built.problems[0].column };
  const parts = decodePointer(pointer);
  let current = '';
  let last = built.starts.get('') ?? 0;
  for (const part of parts) {
    const next = `${current}/${encodePart(part)}`;
    if (built.starts.has(next)) {
      current = next;
      last = built.starts.get(next);
      continue;
    }
    const keyPos = built.starts.get(`${next}#key`);
    if (keyPos !== undefined) return offsetToLineColumn(built.text, keyPos);
    return offsetToLineColumn(built.text, last);
  }
  return offsetToLineColumn(built.text, last);
}

export function parseJsonText(text, { maxBytes } = {}) {
  if (typeof text !== 'string') {
    return { problems: [{ path: '', line: 1, column: 1, message: 'screen text must be a string' }] };
  }
  const raw = stripBom(text);
  if (maxBytes !== undefined && Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return {
      problems: [
        {
          path: '',
          line: 1,
          column: 1,
          message: `screen text is larger than ${maxBytes} bytes`,
        },
      ],
    };
  }
  try {
    const tree = JSON.parse(raw);
    if (tree === null || typeof tree !== 'object' || Array.isArray(tree)) {
      const at = locateJsonPath(raw, '');
      return { problems: [{ path: '', ...at, message: 'screen tree root must be an object' }] };
    }
    return { tree, text: raw };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid json';
    const match = /position\s+(\d+)/i.exec(message);
    const offset = match ? Number(match[1]) : 0;
    const at = offsetToLineColumn(raw, Number.isFinite(offset) ? offset : 0);
    return { problems: [{ path: '', ...at, message: `invalid json: ${message}` }] };
  }
}

export { decodePointer, offsetToLineColumn, stripBom };
