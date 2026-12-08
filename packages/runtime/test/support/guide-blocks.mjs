// Reads the tagged request blocks of the admin integration guide and replays them with `fetch` only.
// A block is an HTML comment tag followed by a fenced `http` block:
//   <!-- example: id=sign-in expect=200 keys=token,session.identity.id save=token:token -->
// Tag attributes: id (required), expect (status, required), keys (JSON paths that must exist), save (`name:path` pairs
// stored for later blocks), eq (`path:value` pairs that must match as text). Placeholders in the block are `{{name}}`:
// saved names, the values the caller passes, and `{{key}}`, which is a fresh idempotency key at every use.
import { randomBytes } from 'node:crypto';

const BLOCK = /<!--\s*example:\s*([^>]*?)\s*-->\s*\n```http\n([\s\S]*?)\n```/g;
const REQUEST_LINE = /^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S*)\s*$/;

const attributes = (text) => {
  const out = {};
  for (const part of text.trim().split(/\s+/)) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
};

/** Every tagged block in document order. Throws on a block that cannot be understood, naming it. */
export function parseGuide(markdown) {
  const blocks = [];
  for (const match of markdown.matchAll(BLOCK)) {
    const tag = attributes(match[1]);
    const where = tag.id ?? `block ${blocks.length + 1}`;
    if (!tag.id || !/^[a-z0-9][a-z0-9-]*$/.test(tag.id))
      throw new Error(`${where}: the tag needs an id of lower-case words`);
    if (blocks.some((b) => b.id === tag.id)) throw new Error(`${where}: the id is used twice`);
    if (!/^\d{3}$/.test(tag.expect ?? '')) throw new Error(`${where}: the tag needs expect=<status>`);
    const [head, ...rest] = match[2].split('\n');
    const request = REQUEST_LINE.exec(head.trim());
    if (request === null) throw new Error(`${where}: the first line must be METHOD /path`);
    const split = rest.findIndex((line) => line.trim() === '');
    const headerLines = split === -1 ? rest : rest.slice(0, split);
    const body = split === -1 ? '' : rest.slice(split + 1).join('\n');
    const headers = {};
    for (const line of headerLines) {
      const colon = line.indexOf(':');
      if (colon <= 0) throw new Error(`${where}: "${line}" is not a header line`);
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    blocks.push({
      id: tag.id,
      expect: Number(tag.expect),
      keys: (tag.keys ?? '').split(',').filter(Boolean),
      save: Object.fromEntries(
        (tag.save ?? '')
          .split(',')
          .filter(Boolean)
          .map((p) => [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)]),
      ),
      eq: Object.fromEntries(
        (tag.eq ?? '')
          .split(',')
          .filter(Boolean)
          .map((p) => [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)]),
      ),
      method: request[1],
      path: request[2],
      headers,
      body,
    });
  }
  return blocks;
}

export const pathValue = (value, path) =>
  path.split('.').reduce((node, part) => (node === null || typeof node !== 'object' ? undefined : node[part]), value);

const fill = (text, vars, id) =>
  text.replace(/\{\{([a-z0-9_]+)\}\}/g, (_all, name) => {
    if (name === 'key') return randomBytes(12).toString('hex');
    if (!(name in vars))
      throw new Error(`${id}: the placeholder {{${name}}} has no value from an earlier block or the caller`);
    return String(vars[name]);
  });

/**
 * Replays the blocks in order. Returns the ids that ran. A failing block throws an error that starts with its id, so the
 * test output says which example in the guide is wrong.
 */
export async function replay(blocks, { base, vars = {}, fetchImpl = fetch }) {
  const saved = { ...vars };
  const ran = [];
  for (const block of blocks) {
    const headers = Object.fromEntries(Object.entries(block.headers).map(([k, v]) => [k, fill(v, saved, block.id)]));
    const body = block.body === '' ? undefined : fill(block.body, saved, block.id);
    const answer = await fetchImpl(`${base}${fill(block.path, saved, block.id)}`, {
      method: block.method,
      headers,
      body,
    });
    const text = await answer.text();
    if (answer.status !== block.expect)
      throw new Error(`${block.id}: expected status ${block.expect}, got ${answer.status}: ${text.slice(0, 200)}`);
    let json;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = undefined;
    }
    for (const key of block.keys) {
      if (pathValue(json, key) === undefined) throw new Error(`${block.id}: the answer has no "${key}"`);
    }
    for (const [path, want] of Object.entries(block.eq)) {
      const got = pathValue(json, path);
      if (String(got) !== want)
        throw new Error(`${block.id}: "${path}" is ${JSON.stringify(got)}, the guide says ${want}`);
    }
    for (const [name, path] of Object.entries(block.save)) {
      const value = pathValue(json, path);
      if (value === undefined) throw new Error(`${block.id}: cannot save ${name}, the answer has no "${path}"`);
      saved[name] = value;
    }
    ran.push(block.id);
  }
  return ran;
}

const PARAM = /\{\{[a-z0-9_]+\}\}|:[A-Za-z0-9_]+/g;
const strip = (path) => path.split('?')[0].replace(PARAM, ':x').replace(/\/$/, '') || '/';

/** Every `METHOD /path` the guide mentions, in tagged blocks or in prose and tables, as `METHOD /normalised/path`. */
export function documentedRoutes(markdown) {
  const out = new Set();
  for (const m of markdown.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9_\-/.:{}]*)/g))
    out.add(`${m[1]} ${strip(m[2])}`);
  return out;
}

/** A registered route id such as `PUT /api/roles/:id` in the same normal form. */
export const routeKey = (id) => {
  const [method, path] = id.split(' ');
  return `${method} ${strip(path)}`;
};
