export type TreeNode = {
  component: string;
  props?: Record<string, unknown>;
  children?: TreeNode[] | Record<string, TreeNode[]>;
  slots?: Record<string, TreeNode[]>;
};
export type Limits = { maxBytes: number; maxDepth: number; maxNodes: number };
// Keep in step with packages/contracts/src/admin/limits.mjs (TREE_MAX_*).
export const LIMITS: Limits = { maxBytes: 262144, maxDepth: 12, maxNodes: 2000 };
export const CORE_OWNED: ReadonlySet<string> = new Set(['LoginForm', 'PasswordChange', 'MfaEnrollment', 'SecretField']);
export const UNSUPPORTED = '__unsupported';

export type Problem = { code: 'root' | 'too_large' | 'too_deep' | 'too_many_nodes' | 'shape'; message: string };
export type Normalized = { root: TreeNode | null; problems: Problem[]; unsupported: string[] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Re-checks the limits and the allow-list in the browser. An unknown component becomes a visible placeholder, never a failure of the page. */
export function normalize(tree: unknown, allowed: ReadonlySet<string>, limits: Limits = LIMITS): Normalized {
  const problems: Problem[] = [];
  const unsupported: string[] = [];
  if (!isRecord(tree) || tree.component !== 'Page') {
    return {
      root: null,
      problems: [{ code: 'root', message: 'A screen has exactly one Page at its root.' }],
      unsupported,
    };
  }
  if (new TextEncoder().encode(JSON.stringify(tree)).length > limits.maxBytes) {
    return {
      root: null,
      problems: [{ code: 'too_large', message: 'The screen is larger than the limit.' }],
      unsupported,
    };
  }
  let nodes = 0;
  let tooDeep = false;
  const walk = (raw: unknown, depth: number): TreeNode | null => {
    nodes++;
    if (depth > limits.maxDepth) {
      tooDeep = true;
      return null;
    }
    if (!isRecord(raw) || typeof raw.component !== 'string') {
      problems.push({ code: 'shape', message: 'A node needs a component name.' });
      return null;
    }
    const name = raw.component;
    if (!allowed.has(name) || CORE_OWNED.has(name)) {
      unsupported.push(name);
      return { component: UNSUPPORTED, props: { name } };
    }
    const node: TreeNode = { component: name, props: isRecord(raw.props) ? raw.props : {} };
    const kids = raw.children;
    if (Array.isArray(kids)) {
      node.children = kids.map((k) => walk(k, depth + 1)).filter((k): k is TreeNode => k !== null);
    } else if (isRecord(kids)) {
      const slots: Record<string, TreeNode[]> = {};
      for (const [slot, list] of Object.entries(kids)) {
        if (Array.isArray(list))
          slots[slot] = list.map((k) => walk(k, depth + 1)).filter((k): k is TreeNode => k !== null);
      }
      node.children = slots;
    }
    if (isRecord(raw.slots)) {
      const slots: Record<string, TreeNode[]> = {};
      for (const [slot, list] of Object.entries(raw.slots)) {
        if (Array.isArray(list))
          slots[slot] = list.map((k) => walk(k, depth + 1)).filter((k): k is TreeNode => k !== null);
      }
      node.slots = slots;
    }
    return node;
  };
  const root = walk(tree, 1);
  if (tooDeep) problems.push({ code: 'too_deep', message: 'The screen nests deeper than the limit.' });
  if (nodes > limits.maxNodes)
    problems.push({ code: 'too_many_nodes', message: 'The screen has more nodes than the limit.' });
  const refuse = problems.some((p) => p.code === 'too_deep' || p.code === 'too_many_nodes');
  return { root: refuse ? null : root, problems, unsupported };
}

/** A text prop is plain text, a map from locale code to text, or `{ key }` for a line in the plugin's own pack.
 *  The first match wins: a pack line, exact locale, language, English, then the first key. Nothing is evaluated. */
export function resolveText(value: unknown, locale: string, pack: Readonly<Record<string, string>> = {}): string {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return '';
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === 'key') {
    const key = value.key;
    if (typeof key !== 'string' || !Object.hasOwn(pack, key)) return '';
    return pack[key] ?? '';
  }
  const language = locale.split('-')[0] ?? locale;
  for (const key of [locale, language, 'en']) {
    const found = value[key];
    if (typeof found === 'string') return found;
  }
  const first = keys.sort()[0];
  return first !== undefined && typeof value[first] === 'string' ? (value[first] as string) : '';
}

/** Every component name in the tree, for the allow-list test and for the outline. */
export function names(node: TreeNode): string[] {
  const out = [node.component];
  const kids = node.children;
  const lists = Array.isArray(kids) ? [kids] : kids ? Object.values(kids) : [];
  for (const list of lists) for (const k of list) out.push(...names(k));
  if (node.slots) for (const list of Object.values(node.slots)) for (const k of list) out.push(...names(k));
  return out;
}

/** Collect declared data sources from DataTable, RecordView, List and Form load props. */
export function collectSources(
  node: TreeNode,
  path = '0',
): Map<string, { route: string; query?: Record<string, unknown> }> {
  const out = new Map<string, { route: string; query?: Record<string, unknown> }>();
  const source = node.props?.source;
  if (isRecord(source) && typeof source.route === 'string') {
    out.set(path, {
      route: source.route,
      query: isRecord(source.query) ? source.query : undefined,
    });
  }
  const load = node.props?.load;
  if (isRecord(load) && typeof load.route === 'string') {
    out.set(`${path}.load`, {
      route: load.route,
      query: isRecord(load.query) ? load.query : undefined,
    });
  }
  const kids = node.children;
  const lists = Array.isArray(kids) ? [kids] : kids ? Object.values(kids) : [];
  let i = 0;
  for (const list of lists) {
    for (const child of list) {
      for (const [k, v] of collectSources(child, `${path}.${i++}`)) out.set(k, v);
    }
  }
  if (node.slots) {
    for (const [slot, list] of Object.entries(node.slots)) {
      let j = 0;
      for (const child of list) {
        for (const [k, v] of collectSources(child, `${path}.${slot}.${j++}`)) out.set(k, v);
      }
    }
  }
  return out;
}
