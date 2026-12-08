import { operationsOf } from './spec.mjs';
import { toTs } from './typescript.mjs';

function exampleValue(schema) {
  if (!schema || typeof schema !== 'object') return 'example';
  if (schema.example !== undefined) return schema.example;
  if (schema.$ref) return 'example';
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes('integer') || types.includes('number')) return 1;
  if (types.includes('boolean')) return true;
  if (types.includes('array')) return [];
  if (types.includes('object')) return {};
  return 'example';
}

export function emitReference(doc) {
  const ops = operationsOf(doc);
  const byTag = new Map();
  for (const op of ops) {
    const tag = op.tags[0] ?? 'Other';
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(op);
  }
  const lines = [
    '---',
    'title: API reference',
    'section: API',
    'order: 11',
    '---',
    '',
    '# API reference',
    '',
    'Generated from the storefront OpenAPI document. Do not edit this page by hand.',
    '',
    `Document version: ${doc.info?.version ?? 'unknown'}.`,
    '',
  ];
  for (const tag of [...byTag.keys()].sort()) {
    lines.push(`## ${tag}`, '');
    for (const op of byTag.get(tag)) {
      lines.push(`### \`${op.method} ${op.path}\``, '');
      if (op.summary) lines.push(op.summary, '');
      if (op.description) lines.push(op.description, '');
      lines.push(`Operation id: \`${op.operationId}\`.`, '');
      lines.push('| Parameter | In | Required | Type |', '| --- | --- | --- | --- |');
      for (const param of op.parameters) {
        lines.push(
          `| \`${param.name}\` | ${param.in} | ${param.required ? 'yes' : 'no'} | \`${toTs(param.schema ?? { type: 'string' })}\` |`,
        );
      }
      if (op.parameters.length === 0) lines.push('| _(none)_ | | | |');
      lines.push('', '| Status | Description |', '| --- | --- |');
      for (const [status, response] of Object.entries(op.responses)) {
        lines.push(`| ${status} | ${response.description ?? ''} |`);
      }
      const server = doc.servers?.[0]?.url ?? 'https://shop-api.example.test';
      const query = op.parameters
        .filter((param) => param.in === 'query')
        .map((param) => `${param.name}=${encodeURIComponent(String(exampleValue(param.schema)))}`)
        .join('&');
      const url = `${server}${op.path}${query ? `?${query}` : ''}`;
      lines.push(
        '',
        '```bash',
        `curl -sS '${url}' \\`,
        "  -H 'X-Publishable-Key: example' \\",
        "  -H 'Origin: https://shop.example.test'",
        '```',
        '',
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
