import type { Plain, PluginContext } from '#sdk';
import { exponentFor } from '#sdk/money';

export const TAG = /\{\{\s*([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\s*\}\}/g;
const MAX_TEMPLATE_LENGTH = 50_000;

export type TemplateFields = {
  subject: string;
  body_html: string;
  body_text: string;
};

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function valueAt(vars: Record<string, unknown>, path: string): string {
  const parts = path.split('.');
  let current: unknown = vars;
  for (const part of parts) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return '';
    current = (current as Record<string, unknown>)[part];
  }
  if (typeof current === 'string') return current;
  if (typeof current === 'number' || typeof current === 'boolean') return String(current);
  return '';
}

export function substitute(text: string, vars: Record<string, unknown>): string {
  return text.replace(TAG, (_match, name: string) => escapeHtml(valueAt(vars, name)));
}

export function validateTemplate(text: string): string[] {
  const problems: string[] = [];
  if (text.length > MAX_TEMPLATE_LENGTH) {
    problems.push(`template exceeds ${MAX_TEMPLATE_LENGTH} characters`);
  }
  if (text.includes('{{{') || text.includes('{{&') || text.includes('{{#')) {
    problems.push('raw or logic markers are not allowed');
  }
  const matched = new Set<string>();
  for (const match of text.matchAll(TAG)) {
    matched.add(match[0]);
  }
  let copy = text;
  for (const token of matched) {
    copy = copy.split(token).join('\0');
  }
  if (copy.includes('{{') || copy.includes('}}')) {
    problems.push('unclosed or invalid template tag');
  }
  return problems;
}

export function renderBuiltin(template: TemplateFields, vars: Record<string, unknown>): TemplateFields {
  const subject = substitute(template.subject, vars).replaceAll(/[\r\n]+/g, ' ');
  return {
    subject,
    body_html: substitute(template.body_html, vars),
    body_text: substitute(template.body_text, vars),
  };
}

export async function renderWithSlot(
  ctx: PluginContext,
  template: TemplateFields,
  vars: Record<string, unknown>,
): Promise<TemplateFields> {
  const renderOne = async (field: string): Promise<string> => {
    const answer = (await ctx.sdk.slots.call({
      slot: 'template-engine',
      handler: 'render',
      input: { template: field, data: vars as Plain, format: 'html' },
    })) as { output?: unknown };
    if (typeof answer?.output !== 'string') {
      throw new Error('template-engine render did not return output');
    }
    return answer.output;
  };
  const subject = (await renderOne(template.subject)).replaceAll(/[\r\n]+/g, ' ');
  return {
    subject,
    body_html: await renderOne(template.body_html),
    body_text: await renderOne(template.body_text),
  };
}

export function renderTemplate(template: TemplateFields, vars: Record<string, unknown>): TemplateFields {
  return renderBuiltin(template, vars);
}

export function formatMinor(amount: string, currency: string): string {
  if (!/^-?\d+$/.test(amount)) return `${amount} ${currency}`;
  const negative = amount.startsWith('-');
  const digits = (negative ? amount.slice(1) : amount).replace(/^0+(?=\d)/, '') || '0';
  const exponent = exponentFor(currency);
  if (exponent === 0) {
    return `${negative ? '-' : ''}${digits} ${currency}`;
  }
  const padded = digits.padStart(exponent + 1, '0');
  const whole = padded.slice(0, padded.length - exponent);
  const fraction = padded.slice(padded.length - exponent);
  return `${negative ? '-' : ''}${whole}.${fraction} ${currency}`;
}

export function tagNamesIn(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(TAG)) {
    names.push(match[1]);
  }
  return names;
}
