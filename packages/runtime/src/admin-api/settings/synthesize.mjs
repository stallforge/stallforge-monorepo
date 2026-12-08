// Build a JSON Schema and default UI schema from a plugin's declared settings list.

const WIDGET_FOR = Object.freeze({
  string: 'text',
  number: 'number',
  boolean: 'switch',
  enum: 'select',
  secret: 'password',
  json: 'json',
});

function propertyFor(setting) {
  switch (setting.type) {
    case 'string':
      return { type: 'string' };
    case 'number':
      return { type: 'number' };
    case 'boolean':
      return { type: 'boolean' };
    case 'enum':
      return { type: 'string', enum: [...(setting.values ?? [])] };
    case 'secret':
      return { type: 'string', writeOnly: true, 'x-secret': true, format: 'secret' };
    case 'json':
      return {
        oneOf: [
          { type: 'object' },
          { type: 'array' },
          { type: 'string' },
          { type: 'number' },
          { type: 'boolean' },
          { type: 'null' },
        ],
      };
    default:
      throw new TypeError(`unknown setting type "${setting.type}"`);
  }
}

/**
 * @param {Array<{ key: string, type: string, values?: string[], required?: boolean }>} settings
 * @param {{ owner?: string }} [options]
 */
export function synthesizeSchema(settings, options = {}) {
  const list = Array.isArray(settings) ? settings : [];
  const properties = {};
  const required = [];
  const ui_schema = {};
  // Owner is reserved for label-key helpers used by the admin renderer.
  const owner = typeof options.owner === 'string' ? options.owner : 'plugin';

  list.forEach((setting, index) => {
    properties[setting.key] = propertyFor(setting);
    if (setting.required === true && setting.type !== 'secret') required.push(setting.key);
    ui_schema[setting.key] = {
      order: index,
      'ui:widget': WIDGET_FOR[setting.type] ?? 'text',
      // Convention: labels resolve as `${owner}.settings.${key}.label` in the translation pack.
      group: owner === 'core' ? 'platform' : undefined,
    };
    if (ui_schema[setting.key].group === undefined) delete ui_schema[setting.key].group;
  });

  const schema = {
    type: 'object',
    additionalProperties: false,
    properties,
  };
  if (required.length > 0) schema.required = required;
  return { schema, ui_schema };
}
