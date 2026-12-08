// The admin's own view of a settings form. The server answers a JSON Schema and a UI schema; this module turns them into
// a flat list of fields so the renderer never reads a schema keyword. Nothing here is compiled or evaluated.
export type FieldKind =
  | 'string'
  | 'text'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'enum'
  | 'secret'
  | 'list'
  | 'json'
  | 'url'
  | 'duration'
  | 'money';

export type FormField = {
  id: string;
  kind: FieldKind;
  labelKey: string;
  helpKey?: string;
  placeholderKey?: string;
  group?: string;
  order: number;
  required: boolean;
  visibleWhen?: unknown;
  options?: readonly { value: string; labelKey: string }[];
  constraints: Readonly<Record<string, unknown>>;
  default?: unknown;
  /** True for a construct the renderer cannot show (a complex `oneOf`, say): that field shows a note and nothing else. */
  unsupported?: boolean;
};

export type FormAction = {
  id: string;
  labelKey: string;
  route: string;
  method: string;
  permission: string;
  needsSavedValues: boolean;
};

export type FormDescription = {
  owner: string;
  source: 'schema' | 'declared' | 'core';
  version: string;
  readonly: boolean;
  fields: readonly FormField[];
  values: Readonly<Record<string, unknown>>;
  secretsSet: Readonly<Record<string, boolean>>;
  actions: readonly FormAction[];
};

/** The answer of GET /api/admin/settings-form/:owner, as far as this module reads it. */
export type FormAnswer = {
  owner: string;
  source: string;
  schema: unknown;
  ui_schema?: unknown;
  values?: unknown;
  secrets?: unknown;
  version: string;
  readonly?: boolean;
  actions?: unknown;
  error?: string | null;
};

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

const WIDGET_KIND: Readonly<Record<string, FieldKind>> = {
  text: 'string',
  textarea: 'text',
  password: 'secret',
  integer: 'integer',
  number: 'number',
  money: 'money',
  select: 'enum',
  radio: 'enum',
  multiselect: 'list',
  checkbox: 'boolean',
  switch: 'boolean',
  date: 'string',
  color: 'string',
  url: 'url',
  email: 'string',
  json: 'json',
  list: 'list',
  object: 'json',
};

/** Widget first, then the schema type. An unknown widget falls back to the type default and is reported through `warn`. */
export function kindOf(
  prop: Record<string, unknown>,
  widget: string | undefined,
  warn: (message: string) => void = () => {},
): FieldKind {
  if (widget !== undefined) {
    const mapped = WIDGET_KIND[widget];
    if (mapped !== undefined) return mapped;
    warn(`Unknown widget "${widget}"; using the type default.`);
  }
  if (prop['x-secret'] === true) return 'secret';
  const format = str(prop.format);
  switch (prop.type) {
    case 'boolean':
      return 'boolean';
    case 'integer':
      return 'integer';
    case 'number':
      return 'number';
    case 'array':
      return 'list';
    case 'object':
      return 'json';
    case 'string':
      if (Array.isArray(prop.enum)) return 'enum';
      if (format === 'uri' || format === 'url') return 'url';
      if (format === 'duration') return 'duration';
      return 'string';
    default:
      return 'string';
  }
}

const KEEP = [
  'minimum',
  'maximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
] as const;

export function describe(answer: FormAnswer, warn?: (message: string) => void): FormDescription {
  const schema = obj(answer.schema);
  const props = obj(schema.properties);
  const required = new Set(
    Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : [],
  );
  const ui = obj(answer.ui_schema);
  const owner = answer.owner;
  const fields: FormField[] = Object.entries(props).map(([id, raw], index): FormField => {
    const prop = obj(raw);
    const hints = obj(ui[id]);
    const kind = kindOf(prop, str(hints.widget) ?? str(hints['ui:widget']), warn);
    const constraints: Record<string, unknown> = {};
    for (const key of KEEP) if (prop[key] !== undefined) constraints[key] = prop[key];
    const currency = str(prop['x-currency']);
    if (currency !== undefined) constraints.currency = currency;
    const items = obj(prop.items);
    if (kind === 'list')
      constraints.itemKind = items.type === 'integer' ? 'integer' : items.type === 'number' ? 'number' : 'string';
    const enumValues = Array.isArray(prop.enum) ? prop.enum : Array.isArray(items.enum) ? items.enum : undefined;
    const field: FormField = {
      id,
      kind,
      labelKey: str(hints.label) ?? owner + '.settings.' + id + '.label',
      order: typeof hints.order === 'number' ? hints.order : index,
      required: required.has(id),
      constraints,
      unsupported: ['oneOf', 'anyOf', 'allOf', '$ref'].some((k) => prop[k] !== undefined),
    };
    const help = str(hints.help);
    if (help !== undefined) field.helpKey = help;
    const placeholder = str(hints.placeholder);
    if (placeholder !== undefined) field.placeholderKey = placeholder;
    const group = str(hints.group);
    if (group !== undefined) field.group = group;
    if (hints.visibleWhen !== undefined) field.visibleWhen = hints.visibleWhen;
    if (prop.default !== undefined) field.default = prop.default;
    if (enumValues !== undefined)
      field.options = enumValues
        .filter((v): v is string => typeof v === 'string')
        .map((value) => ({ value, labelKey: owner + '.settings.' + id + '.option.' + value }));
    return field;
  });
  fields.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const secretsSet: Record<string, boolean> = {};
  for (const [id, state] of Object.entries(obj(answer.secrets))) secretsSet[id] = obj(state).set === true;
  const actions = (Array.isArray(answer.actions) ? answer.actions : [])
    .map(obj)
    .filter((a) => str(a.id) && str(a.route))
    .map(
      (a): FormAction => ({
        id: String(a.id),
        labelKey: str(a.label_key) ?? owner + '.settings.action.' + String(a.id),
        route: String(a.route),
        method: str(a.method) ?? 'POST',
        permission: str(a.permission) ?? '',
        needsSavedValues: a.needs_saved_values !== false,
      }),
    );
  return {
    owner,
    source: answer.source === 'declared' || answer.source === 'core' ? answer.source : 'schema',
    version: answer.version,
    readonly: answer.readonly === true,
    fields,
    values: obj(answer.values),
    secretsSet,
    actions,
  };
}
