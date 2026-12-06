// A heuristic scan of a plugin's single-file ES module (or its TypeScript source). It reads tokens and never runs
// code. The loader and the CLI refuse what it rejects; the facade and the host enforce the same limits at run time,
// so the scan is a guardrail and not a security boundary.
import pkg from '../package.json' with { type: 'json' };
import { METHODS } from './facade.mjs';

export const SDK_PACKAGE = pkg.name;
export const SCAN_RULES = Object.freeze([
  'forbidden-import',
  'bare-specifier',
  'relative-import',
  'runtime-internal',
  'dynamic-import',
  'require-call',
  'eval',
  'new-function',
  'process-env',
  'process-binding',
  'direct-fetch',
  'undeclared-capability',
  'unused-capability',
  'syntax',
]);

const FORBIDDEN = new Set([
  'fs',
  'fs/promises',
  'net',
  'http',
  'https',
  'http2',
  'dgram',
  'dns',
  'dns/promises',
  'tls',
  'child_process',
  'worker_threads',
  'cluster',
  'vm',
  'module',
  'process',
]);
// Built-ins a database driver bundle may import on top of the default list. A profile is opt-in by name and is
// never the default; the host applies it only to a bundle it has pinned by hash.
export const DRIVER_NODE_BUILTINS = Object.freeze([
  'net',
  'tls',
  'dns',
  'dns/promises',
  'crypto',
  'stream',
  'os',
  'zlib',
  'module',
]);
// Built-ins a bundled file-storage plugin may import on top of the default list. Opt-in by name; the host applies it
// only to image plugins of type file-storage.
export const STORAGE_NODE_BUILTINS = Object.freeze(['fs', 'fs/promises', 'crypto']);
export const SCAN_PROFILES = Object.freeze({
  'database-driver': Object.freeze({ allowNode: DRIVER_NODE_BUILTINS, allowProcessEnv: true }),
  storage: Object.freeze({ allowNode: STORAGE_NODE_BUILTINS, allowProcessEnv: false }),
});
const ALLOWED_NODE = new Set(['buffer', 'util', 'events', 'path', 'url', 'assert', 'string_decoder']);
const REGEX_AFTER = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);
const GLOBAL_OBJECTS = new Set(['globalThis', 'self', 'window']);
const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$‌‍]/u;
const MAX_FINDINGS = 100;

function tokenize(source) {
  const tokens = [];
  const problems = [];
  const n = source.length;
  const templates = [];
  let depth = 0;
  let i = source.startsWith('#!') ? Math.max(source.indexOf('\n'), 0) : 0;
  const push = (type, value, at) => tokens.push({ type, value, at });
  const regexOk = () => {
    const last = tokens.at(-1);
    if (!last) return true;
    if (last.type === 'punct') return ![')', ']', '}'].includes(last.value);
    return last.type === 'id' && REGEX_AFTER.has(last.value);
  };
  // Reads template text from "from" up to the end of the literal or up to the next ${ and returns the new index.
  const templateText = (from) => {
    let j = from;
    while (j < n) {
      if (source[j] === '\\') j += 2;
      else if (source[j] === '`') {
        push('tmpl', '', from);
        return j + 1;
      } else if (source[j] === '$' && source[j + 1] === '{') {
        push('tmpl', '', from);
        templates.push(depth);
        depth += 1;
        return j + 2;
      } else j += 1;
    }
    problems.push({ at: from, message: 'a template literal is not closed' });
    return n;
  };
  while (i < n) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end < 0 ? n : end;
    } else if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) problems.push({ at: i, message: 'a comment is not closed' });
      i = end < 0 ? n : end + 2;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n && source[j] !== ch && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
      if (source[j] === ch) push('str', source.slice(i + 1, j), i);
      else problems.push({ at: i, message: 'a string is not closed' });
      i = Math.min(j + 1, n);
    } else if (ch === '`') {
      i = templateText(i + 1);
    } else if (ch === '{') {
      depth += 1;
      push('punct', '{', i);
      i += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (templates.length > 0 && depth === templates.at(-1)) {
        templates.pop();
        i = templateText(i + 1);
      } else {
        push('punct', '}', i);
        i += 1;
      }
    } else if (ch === '/' && regexOk() && regexEnd(source, i) > 0) {
      const end = regexEnd(source, i);
      push('regex', '', i);
      i = end;
    } else if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(source[j])) j += 1;
      push('num', '', i);
      i = j;
    } else if (ID_START.test(ch)) {
      let j = i + 1;
      while (j < n && ID_PART.test(source[j])) j += 1;
      push('id', source.slice(i, j), i);
      i = j;
    } else if (source.startsWith('...', i)) {
      push('punct', '...', i);
      i += 3;
    } else if (ch === '?' && source[i + 1] === '.' && !/[0-9]/.test(source[i + 2] ?? '')) {
      push('punct', '.', i);
      i += 2;
    } else {
      push('punct', ch, i);
      i += 1;
    }
  }
  return { tokens, problems };
}

// The index after a regular expression literal that starts at i, or -1 when none closes on the same line.
function regexEnd(source, i) {
  let inClass = false;
  let j = i + 1;
  while (j < source.length && source[j] !== '\n') {
    const c = source[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      j += 1;
      while (j < source.length && /[a-z]/i.test(source[j])) j += 1;
      return j;
    }
    j += 1;
  }
  return -1;
}

function locate(source, at) {
  let line = 1;
  let last = -1;
  for (let k = source.indexOf('\n'); k !== -1 && k < at; k = source.indexOf('\n', k + 1)) {
    line += 1;
    last = k;
  }
  return { line, column: at - last };
}

export const formatFinding = (finding, fileName = 'entry') =>
  `${fileName}:${finding.line}:${finding.column} ${finding.rule}: ${finding.message}`;

export function scan(source, { capabilities, allowRelative = false, profile } = {}) {
  const rules = profile === undefined ? null : Object.hasOwn(SCAN_PROFILES, profile) ? SCAN_PROFILES[profile] : null;
  if (profile !== undefined && !rules) throw new TypeError(`unknown scan profile ${String(profile)}`);
  const { tokens, problems } = tokenize(source);
  const errors = [];
  const warnings = [];
  const imports = [];
  const used = new Map();
  const add = (list, rule, at, message) => {
    if (list.length < MAX_FINDINGS) list.push({ rule, message, ...locate(source, at) });
  };
  for (const problem of problems) add(errors, 'syntax', problem.at, problem.message);
  const is = (k, type, value) => tokens[k]?.type === type && (value === undefined || tokens[k].value === value);
  const afterDot = (k) => is(k - 1, 'punct', '.');
  const closing = (k) => {
    let level = 0;
    for (let j = k; j < tokens.length; j += 1) {
      if (is(j, 'punct', '(')) level += 1;
      else if (is(j, 'punct', ')')) {
        level -= 1;
        if (level === 0) return j;
      }
    }
    return -1;
  };
  // A name followed by (...) and then { is a method definition, not a call.
  const isDefinition = (k) => {
    const close = closing(k + 1);
    return close > 0 && is(close + 1, 'punct', '{');
  };
  // The SDK root, its money helpers, and the package "imports" aliases core plugins use for those.
  const allowedSdk = new Set([SDK_PACKAGE, `${SDK_PACKAGE}/money`, '#sdk', '#sdk/money']);
  const specifier = (value, at) => {
    imports.push(value);
    const node = value.startsWith('node:');
    const base = node ? value.slice(5) : value;
    if (allowedSdk.has(value)) return;
    if (rules?.allowNode.includes(base)) {
      // allowed by the profile
    } else if (FORBIDDEN.has(base)) {
      add(
        errors,
        'forbidden-import',
        at,
        `import of "${value}" is not allowed: a plugin reaches files, the network, processes and other code only through the SDK`,
      );
    } else if (node && ALLOWED_NODE.has(base)) {
      // allowed built-in
    } else if (!node && (value.startsWith('.') || value.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(value))) {
      if (!allowRelative)
        add(
          errors,
          'relative-import',
          at,
          `import of "${value}" is not allowed: a published plugin is one file with every dependency bundled in`,
        );
    } else if (value.startsWith('#') || /(^|\/)(runtime|kernel)(\/|$)/.test(value)) {
      add(errors, 'runtime-internal', at, `import of "${value}" reaches host internals, which a plugin may not use`);
    } else {
      add(
        errors,
        'bare-specifier',
        at,
        `import of "${value}" is not allowed: bundle the dependency into the file; only the SDK and node:buffer, node:util, node:events, node:path, node:url, node:assert and node:string_decoder may be imported`,
      );
    }
  };
  const literalCall = (k, rule, text) => {
    if (is(k + 2, 'str') && is(k + 3, 'punct', ')')) specifier(tokens[k + 2].value, tokens[k + 2].at);
    else add(errors, rule, tokens[k].at, text);
  };

  for (let k = 0; k < tokens.length; k += 1) {
    if (tokens[k].type !== 'id') continue;
    const at = tokens[k].at;
    switch (tokens[k].value) {
      case 'import': {
        if (afterDot(k) || is(k + 1, 'punct', '.')) break;
        if (is(k + 1, 'punct', '(')) {
          literalCall(
            k,
            'dynamic-import',
            'import() with a name that is not a plain string is not allowed; name the module in the source',
          );
          break;
        }
        const typeOnly =
          is(k + 1, 'id', 'type') &&
          (is(k + 2, 'punct', '{') || is(k + 2, 'punct', '*') || (is(k + 2, 'id') && is(k + 3, 'id', 'from')));
        if (typeOnly) break;
        for (let j = k + 1; j < tokens.length && j < k + 400; j += 1) {
          if (tokens[j].type === 'str') {
            specifier(tokens[j].value, tokens[j].at);
            break;
          }
        }
        break;
      }
      case 'export': {
        if (afterDot(k) || is(k + 1, 'id', 'type')) break;
        let j = k + 1;
        if (is(j, 'punct', '{')) {
          let level = 0;
          for (; j < tokens.length; j += 1) {
            if (is(j, 'punct', '{')) level += 1;
            else if (is(j, 'punct', '}')) {
              level -= 1;
              if (level === 0) {
                j += 1;
                break;
              }
            }
          }
        } else if (is(j, 'punct', '*')) {
          j += is(j + 1, 'id', 'as') ? 3 : 1;
        } else break;
        if (is(j, 'id', 'from') && is(j + 1, 'str')) specifier(tokens[j + 1].value, tokens[j + 1].at);
        break;
      }
      case 'require':
        if (!afterDot(k) && is(k + 1, 'punct', '(') && !isDefinition(k))
          literalCall(k, 'require-call', 'require() with a name that is not a plain string is not allowed');
        break;
      case 'eval':
        if (!afterDot(k) && is(k + 1, 'punct', '(')) add(errors, 'eval', at, 'eval is not allowed');
        break;
      case 'Function':
        if (!afterDot(k) && is(k + 1, 'punct', '(')) add(errors, 'new-function', at, 'new Function is not allowed');
        break;
      case 'process': {
        if (afterDot(k)) break;
        const next = tokens[k + 2];
        const viaDot = is(k + 1, 'punct', '.') && next?.type === 'id';
        const viaBracket = is(k + 1, 'punct', '[') && next?.type === 'str';
        const name = viaDot || viaBracket ? next.value : null;
        if (name === 'env' && rules?.allowProcessEnv) {
          // allowed by the profile
        } else if (name === 'env')
          add(errors, 'process-env', at, 'process.env is not allowed; settings come through sdk.settings.get');
        else if (name === 'binding') add(errors, 'process-binding', at, 'process.binding is not allowed');
        break;
      }
      case 'fetch':
        if (is(k + 1, 'punct', '(') && !isDefinition(k)) {
          const owner = tokens[k - 2];
          if (!afterDot(k) || (owner?.type === 'id' && GLOBAL_OBJECTS.has(owner.value)))
            add(errors, 'direct-fetch', at, 'fetch is not allowed; use sdk.network.fetch with a declared domain');
        }
        break;
      case 'sdk':
        if (is(k + 1, 'punct', '.') && is(k + 2, 'id') && is(k + 3, 'punct', '.') && is(k + 4, 'id')) {
          const key = `${tokens[k + 2].value}.${tokens[k + 4].value}`;
          if (Object.hasOwn(METHODS, key) && !used.has(key)) used.set(key, at);
        }
        break;
      default:
    }
  }

  const usedCapabilities = [
    ...new Set([...used.keys()].map((key) => METHODS[key]).filter((capability) => capability !== null)),
  ].sort();
  if (Array.isArray(capabilities)) {
    const declared = new Set(capabilities);
    for (const [key, at] of used)
      if (METHODS[key] !== null && !declared.has(METHODS[key]))
        add(
          errors,
          'undeclared-capability',
          at,
          `sdk.${key} needs the capability "${METHODS[key]}", which the manifest does not declare`,
        );
    for (const capability of declared)
      if (!usedCapabilities.includes(capability))
        add(
          warnings,
          'unused-capability',
          0,
          `the manifest declares "${capability}" but no call written as sdk.<area>.<method> needs it`,
        );
  }
  return { ok: errors.length === 0, errors, warnings, used_capabilities: usedCapabilities, imports };
}
