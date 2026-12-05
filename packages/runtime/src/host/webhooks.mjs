// Inbound webhooks: the declared handler gets the lower-case headers and the exact raw bytes (as text and as base64) and
// answers with a status and a body text. Verifying the signature is the plugin's job.
import { HostError } from './errors.mjs';

export function createWebhooks({ call, manifestOf, isActive }) {
  return {
    async deliver(plugin, name, { headers = {}, body = '' } = {}) {
      const manifest = manifestOf(plugin);
      if (manifest === null) throw new HostError('unknown_plugin', `plugin ${plugin} is not installed`);
      const declared = (manifest.webhooks ?? []).find((item) => item.name === name);
      if (declared === undefined)
        throw new HostError('not_found', `webhook ${String(name)} is not declared by ${plugin}`);
      if (!isActive(plugin)) throw new HostError('unavailable', `plugin ${plugin} is not active`);
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      const lower = {};
      for (const [key, value] of Object.entries(headers))
        if (key.toLowerCase() !== 'cookie') lower[key.toLowerCase()] = String(value);
      const result = await call(plugin, declared.handler, {
        headers: lower,
        body_text: bytes.toString('utf8'),
        body_base64: bytes.toString('base64'),
      });
      const good =
        result !== null &&
        typeof result === 'object' &&
        Number.isInteger(result.status) &&
        result.status >= 100 &&
        result.status <= 599 &&
        typeof result.body_text === 'string';
      if (!good) throw new HostError('bad_webhook_response', 'a webhook handler must return a status and a body_text');
      return { status: result.status, body_text: result.body_text };
    },
  };
}
