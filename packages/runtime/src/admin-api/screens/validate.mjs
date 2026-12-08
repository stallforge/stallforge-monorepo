// Parse screen JSON text, run the contracts tree check, and attach line positions.
import { CORE_OWNED, checkScreenTree } from '#contracts/admin/components';
import { TREE_MAX_BYTES } from '#contracts/admin/limits';
import { locateJsonPath, parseJsonText } from './line-index.mjs';

const PROBLEM_CAP = 50;
const FALLBACK_LOCALE = 'en';
const FORBIDDEN_KEY = /^(style|script|on[A-Za-z0-9_]+)$/;
const BAD_URL = /^(javascript:|data:|http:|\/\/)/i;

function sortProblems(problems) {
  return [...problems]
    .sort((a, b) => a.line - b.line || a.column - b.column || a.path.localeCompare(b.path))
    .slice(0, PROBLEM_CAP);
}

function remapMessage(path, message) {
  const match = /\/component$/.exec(path);
  if (!match) return message;
  for (const name of CORE_OWNED) {
    if (message.includes(name)) return `${name} is managed by the platform and cannot appear in an editable screen.`;
  }
  return message;
}

function walkForbidden(node, path, problems) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) {
      walkForbidden(node[index], `${path}/${index}`, problems);
    }
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    const child = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    if (FORBIDDEN_KEY.test(key)) {
      problems.push({
        path: child,
        message: `remove the "${key}" key; raw HTML, CSS and script are not allowed`,
      });
    }
    if (typeof value === 'string') {
      if (value.includes('<')) {
        problems.push({ path: child, message: 'remove raw HTML markers ("<") from string values' });
      }
      if (BAD_URL.test(value.trim())) {
        problems.push({
          path: child,
          message: 'urls must be https or an admin route id; remove javascript, data, http and protocol-relative urls',
        });
      }
    } else {
      walkForbidden(value, child, problems);
    }
  }
}

function collectMissingText(node, path, locale, missing) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) {
      collectMissingText(node[index], `${path}/${index}`, locale, missing);
    }
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    const child = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((name) => typeof value[name] === 'string')
    ) {
      const keys = Object.keys(value);
      if (keys.length > 0 && keys.every((name) => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(name))) {
        if (!(locale in value) && !(FALLBACK_LOCALE in value)) {
          missing.push({ path: child, locale });
        }
        continue;
      }
    }
    collectMissingText(value, child, locale, missing);
  }
}

function outlineOf(tree) {
  const outline = [];
  const walk = (node, path, depth) => {
    if (outline.length >= 200 || node === null || typeof node !== 'object' || Array.isArray(node)) return;
    if (typeof node.component === 'string') {
      outline.push({ component: node.component, path: path || '/', depth });
    }
    const kids = [];
    if (Array.isArray(node.children)) kids.push(...node.children.map((child, i) => [`${path}/children/${i}`, child]));
    if (node.slots && typeof node.slots === 'object') {
      for (const [slot, list] of Object.entries(node.slots)) {
        if (Array.isArray(list)) {
          for (let i = 0; i < list.length; i += 1) {
            kids.push([`${path}/slots/${slot}/${i}`, list[i]]);
          }
        }
      }
    }
    for (const [childPath, child] of kids) walk(child, childPath, depth + 1);
  };
  walk(tree, '', 0);
  return outline;
}

export function validateScreenText(text, { locale } = {}) {
  const parsed = parseJsonText(text, { maxBytes: TREE_MAX_BYTES });
  if (parsed.problems) return { valid: false, problems: sortProblems(parsed.problems), missing_text: [], outline: [] };

  const extra = [];
  walkForbidden(parsed.tree, '', extra);
  const fromContracts = checkScreenTree(parsed.tree).map((item) => ({
    path: item.path,
    message: remapMessage(item.path, item.message),
  }));
  const combined = [...fromContracts, ...extra];
  const problems = sortProblems(
    combined.map((item) => {
      const at = locateJsonPath(parsed.text, item.path || '');
      return { path: item.path || '', line: at.line, column: at.column, message: item.message };
    }),
  );

  const missing_text = [];
  if (typeof locale === 'string' && locale !== '') {
    collectMissingText(parsed.tree, '', locale, missing_text);
  }

  return {
    valid: problems.length === 0,
    problems,
    missing_text,
    outline: outlineOf(parsed.tree),
    tree: parsed.tree,
    text: parsed.text,
  };
}
