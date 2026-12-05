// Reference plugin for the template-engine slot: {{name}} substitution with escaping on by default and no logic.
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const read = (data, name) =>
  name
    .split('.')
    .reduce((value, part) => (value !== null && typeof value === 'object' ? value[part] : undefined), data);

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async render({ template, data, format = 'html' }) {
    const output = template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, name) => {
      const value = read(data, name);
      const text = value === undefined || value === null ? '' : String(value);
      return format === 'html' ? text.replace(/[&<>"']/g, (char) => ESCAPES[char]) : text;
    });
    return { output, escaped: format === 'html' };
  },
  async validate({ template }) {
    const opens = (template.match(/\{\{/g) ?? []).length;
    const closes = (template.match(/\}\}/g) ?? []).length;
    return { valid: opens === closes, errors: opens === closes ? [] : ['unclosed tag'] };
  },
};
