import fs from 'node:fs';
import AjvModule from 'ajv/dist/2020.js';
import { LIMITS, STRING_MAX, TREE_MAX_BYTES, TREE_MAX_DEPTH, TREE_MAX_NODES } from './limits.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const SCREEN_TREE_SCHEMA = JSON.parse(
  fs.readFileSync(new URL('../../schemas/screen-tree.schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
const validateSchema = ajv.compile(SCREEN_TREE_SCHEMA);

export const CORE_OWNED = Object.freeze(['LoginForm', 'PasswordChange', 'MfaEnrollment', 'SecretField']);

// Prop kinds: 'text' | 'text!' | 'binding' | 'binding!' | enum array | number ranges described as objects.
export const COMPONENTS = Object.freeze({
  Page: { props: { title: 'text!', description: 'text' }, slots: ['actions', 'children'], root: true },
  Section: { props: { heading: 'text!', description: 'text' }, slots: ['children'] },
  Stack: { props: { gap: 'gap' }, slots: ['children'] },
  Columns: { props: { count: 'count', min: ['sm', 'md'], gap: 'gap' }, slots: ['children'] },
  Tabs: { props: { items: 'tabs_items' }, slots: ['children'] },
  Divider: { props: {}, slots: [] },
  Heading: { props: { text: 'text!', level: 'heading_level' }, slots: [] },
  Text: {
    props: {
      text: 'text!',
      tone: ['default', 'muted', 'subtle', 'success', 'warning', 'danger'],
      size: ['body', 'meta'],
    },
    slots: [],
  },
  Badge: {
    props: { text: 'text!', tone: ['default', 'muted', 'subtle', 'success', 'warning', 'danger'], icon: 'text' },
    slots: [],
  },
  Banner: {
    props: {
      tone: ['default', 'muted', 'subtle', 'success', 'warning', 'danger'],
      title: 'text',
      text: 'text',
    },
    slots: ['actions'],
  },
  Link: { props: { text: 'text!', to: 'url!' }, slots: [] },
  Image: {
    props: { source: 'url!', alt: 'text', decorative: 'boolean', width: 'number', height: 'number' },
    slots: [],
  },
  Icon: { props: { name: 'text!', label: 'text' }, slots: [] },
  Money: { props: { amount: 'binding!', currency: 'binding!' }, slots: [] },
  DateTime: { props: { value: 'binding!', format: ['date', 'datetime', 'relative'] }, slots: [] },
  Number: { props: { value: 'binding!', style: ['integer', 'decimal', 'percent'] }, slots: [] },
  KeyValueList: { props: { items: 'any' }, slots: [] },
  EmptyState: { props: { heading: 'text', text: 'text' }, slots: ['action'] },
  DataTable: {
    props: {
      source: 'any',
      columns: 'any',
      rowLink: 'any',
      filters: 'any',
      rowActions: 'any',
      bulkActions: 'any',
      pageSize: 'number',
      defaultSort: 'any',
    },
    slots: [],
  },
  RecordView: { props: { source: 'any', fields: 'any' }, slots: [] },
  List: { props: { source: 'any', titleField: 'text', metaFields: 'any', itemLink: 'any' }, slots: [] },
  Form: {
    props: { load: 'any', submit: 'any', schema: 'any', successText: 'text' },
    slots: [],
  },
  ActionButton: {
    props: {
      label: 'text!',
      tone: ['primary', 'secondary', 'danger'],
      action: 'any',
      confirm: 'any',
      inputForm: 'any',
      successText: 'text',
    },
    slots: [],
  },
  ActionMenu: { props: { label: 'text!', items: 'any' }, slots: [] },
});

const LOCALE_KEY = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
const BIND_PATH = /^[a-zA-Z_][a-zA-Z0-9_]{0,40}(\.[a-zA-Z_][a-zA-Z0-9_]{0,40}){0,8}$/;
const HTTPS_OR_ROUTE = /^(https:\/\/[^\s<>]+|route:[a-z][a-z0-9_.:/-]{0,100})$/;

function add(errors, path, message) {
  errors.push({ path, message });
}

function walkStrings(value, visit) {
  if (typeof value === 'string') {
    visit(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walkStrings(item, visit);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === 'bind') continue;
      walkStrings(child, visit);
    }
  }
}

function checkTextValue(errors, path, value, required) {
  if (value === undefined) {
    if (required) add(errors, path, 'is required');
    return;
  }
  if (typeof value === 'string') {
    if (value.includes('<')) add(errors, path, 'string values must not contain "<"');
    if (value.length > STRING_MAX) add(errors, path, `string longer than ${STRING_MAX}`);
    return;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, text] of Object.entries(value)) {
      if (!LOCALE_KEY.test(key)) add(errors, `${path}/${key}`, 'locale key is not a locale code');
      if (typeof text !== 'string') {
        add(errors, `${path}/${key}`, 'locale map values must be strings');
        continue;
      }
      if (text.includes('<')) add(errors, `${path}/${key}`, 'string values must not contain "<"');
      if (text.length > STRING_MAX) add(errors, `${path}/${key}`, `string longer than ${STRING_MAX}`);
    }
    return;
  }
  add(errors, path, 'must be a string or a locale map');
}

function checkBinding(errors, path, value, required) {
  if (value === undefined) {
    if (required) add(errors, path, 'is required');
    return;
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    typeof value.bind !== 'string' ||
    !BIND_PATH.test(value.bind)
  ) {
    add(errors, path, 'binding must be an object with a single bind path');
  }
}

function checkUrl(errors, path, value, required) {
  if (value === undefined) {
    if (required) add(errors, path, 'is required');
    return;
  }
  if (typeof value !== 'string' || !HTTPS_OR_ROUTE.test(value)) {
    add(errors, path, 'url must be https or an admin route id with a route: prefix');
  }
}

function checkProp(errors, path, kind, value) {
  const required = typeof kind === 'string' && kind.endsWith('!');
  const base = typeof kind === 'string' ? kind.replace(/!$/, '') : kind;
  if (Array.isArray(base)) {
    if (value === undefined) return;
    if (!base.includes(value)) add(errors, path, `must be one of ${base.join(', ')}`);
    return;
  }
  switch (base) {
    case 'text':
      checkTextValue(errors, path, value, required);
      break;
    case 'binding':
      checkBinding(errors, path, value, required);
      break;
    case 'url':
      checkUrl(errors, path, value, required);
      break;
    case 'boolean':
      if (value === undefined) {
        if (required) add(errors, path, 'is required');
        break;
      }
      if (typeof value !== 'boolean') add(errors, path, 'must be a boolean');
      break;
    case 'number':
      if (value === undefined) {
        if (required) add(errors, path, 'is required');
        break;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) add(errors, path, 'must be a number');
      break;
    case 'gap':
      if (value === undefined) break;
      if (!Number.isInteger(value) || value < 1 || value > 8) add(errors, path, 'gap must be an integer from 1 to 8');
      break;
    case 'count':
      if (value === undefined) break;
      if (!Number.isInteger(value) || value < 1 || value > 4) add(errors, path, 'count must be an integer from 1 to 4');
      break;
    case 'heading_level':
      if (value === undefined) break;
      if (!Number.isInteger(value) || value < 2 || value > 4) add(errors, path, 'heading level must be 2, 3 or 4');
      break;
    case 'tabs_items':
      if (!Array.isArray(value)) {
        add(errors, path, 'tabs items must be an array');
        break;
      }
      {
        const seen = new Set();
        value.forEach((item, i) => {
          checkTextValue(errors, `${path}/${i}/label`, item?.label, true);
          if (typeof item?.id !== 'string') {
            add(errors, `${path}/${i}/id`, 'tab id is required');
            return;
          }
          if (seen.has(item.id)) add(errors, `${path}/${i}/id`, 'tab ids must be unique');
          seen.add(item.id);
        });
      }
      break;
    case 'any':
      if (value !== undefined)
        walkStrings(value, (text) => {
          if (text.includes('<')) add(errors, path, 'string values must not contain "<"');
        });
      break;
    default:
      break;
  }
}

function childNodes(node) {
  const out = [];
  if (Array.isArray(node.children)) out.push(...node.children);
  if (node.slots && typeof node.slots === 'object') {
    for (const list of Object.values(node.slots)) {
      if (Array.isArray(list)) out.push(...list);
    }
  }
  return out;
}

function visit(node, path, depth, state, errors, limits) {
  state.nodes += 1;
  if (state.nodes > limits.TREE_MAX_NODES) {
    add(errors, path, `tree has more than ${limits.TREE_MAX_NODES} nodes`);
    return;
  }
  if (depth > limits.TREE_MAX_DEPTH) {
    add(errors, path, `tree is deeper than ${limits.TREE_MAX_DEPTH}`);
    return;
  }

  const name = node?.component;
  if (typeof name !== 'string') {
    add(errors, path, 'component is required');
    return;
  }
  if (CORE_OWNED.includes(name) || !COMPONENTS[name]) {
    add(errors, `${path}/component`, `${name} is not an available component.`);
    return;
  }
  if (name === 'Page') {
    state.pageCount += 1;
    if (path !== '') add(errors, path, 'Page is only allowed at the root');
  }

  const spec = COMPONENTS[name];
  const props = node.props ?? {};
  for (const key of Object.keys(props)) {
    if (!(key in spec.props)) add(errors, `${path}/props/${key}`, `unknown prop "${key}"`);
  }
  for (const [key, kind] of Object.entries(spec.props)) {
    checkProp(errors, `${path}/props/${key}`, kind, props[key]);
  }

  if (name === 'Image') {
    const decorative = props.decorative === true;
    if (!decorative && (props.alt === undefined || props.alt === '')) {
      add(errors, `${path}/props/alt`, 'alt is required unless decorative is true');
    }
  }

  if (name === 'Heading') {
    const level = props.level ?? 2;
    if (level > state.nextHeadingLevel) {
      add(errors, `${path}/props/level`, 'heading skips a level');
    }
    state.nextHeadingLevel = Math.min(4, level + 1);
  }

  if (name === 'Tabs' && Array.isArray(props.items)) {
    for (const item of props.items) {
      if (typeof item?.id === 'string') {
        if (state.tabIds.has(item.id)) add(errors, `${path}/props/items`, 'tab ids must be unique in the tree');
        state.tabIds.add(item.id);
      }
    }
  }

  const kids = childNodes(node);
  kids.forEach((child, i) => {
    visit(child, `${path}/children/${i}`, depth + 1, state, errors, limits);
  });
}

export function checkScreenTree(tree, { limits = LIMITS } = {}) {
  const errors = [];
  const resolved = {
    TREE_MAX_BYTES: limits.TREE_MAX_BYTES ?? TREE_MAX_BYTES,
    TREE_MAX_DEPTH: limits.TREE_MAX_DEPTH ?? TREE_MAX_DEPTH,
    TREE_MAX_NODES: limits.TREE_MAX_NODES ?? TREE_MAX_NODES,
  };

  let encoded;
  try {
    encoded = JSON.stringify(tree);
  } catch (error) {
    return [{ path: '', message: `tree is not JSON-serializable (${error.message})` }];
  }
  if (Buffer.byteLength(encoded, 'utf8') > resolved.TREE_MAX_BYTES) {
    return [{ path: '', message: `tree is larger than ${resolved.TREE_MAX_BYTES} bytes` }];
  }

  if (!validateSchema(tree)) {
    for (const error of validateSchema.errors ?? []) {
      const where = error.instancePath || '';
      add(errors, where, error.message ?? 'schema validation failed');
    }
  }

  if (!tree || typeof tree !== 'object') return errors;
  if (tree.component !== 'Page') add(errors, '', 'root component must be Page');

  const state = { nodes: 0, pageCount: 0, nextHeadingLevel: 2, tabIds: new Set() };
  visit(tree, '', 0, state, errors, resolved);
  if (state.pageCount > 1) add(errors, '', 'a tree may have only one Page');
  return errors;
}
