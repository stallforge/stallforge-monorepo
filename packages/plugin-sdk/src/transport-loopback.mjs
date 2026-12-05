// The only transport in version 0. It behaves like the real RPC transport will: every argument and every
// result is checked for plain data and copied through JSON, and every error crosses as { code, message, details }.
import { assertPlain } from './plain.mjs';

export const MAX_MESSAGE_BYTES = 1024 * 1024;

export function toPlainError(error) {
  let details = null;
  if (error && typeof error === 'object' && error.details !== undefined && error.details !== null) {
    try {
      assertPlain(error.details);
      details = JSON.parse(JSON.stringify(error.details));
    } catch {
      details = null;
    }
  }
  return {
    code: typeof error?.code === 'string' ? error.code : 'internal_error',
    message: String(error?.message ?? error),
    details,
  };
}

function roundTrip(value, label) {
  assertPlain(value, label);
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) {
    throw Object.assign(new Error(`${label} is larger than ${MAX_MESSAGE_BYTES} bytes`), { code: 'payload_too_large' });
  }
  return JSON.parse(text);
}

export function createLoopbackTransport(host) {
  const stats = { calls: 0, rejected: 0 };
  return {
    name: 'loopback',
    stats,
    async call(plugin, qualified, args) {
      stats.calls += 1;
      let sent;
      try {
        sent = roundTrip(args, '$args');
      } catch (error) {
        stats.rejected += 1;
        throw toPlainError(error);
      }
      let result;
      try {
        result = await host.invoke(plugin, qualified, sent);
      } catch (error) {
        throw toPlainError(error);
      }
      try {
        return roundTrip(result, '$result');
      } catch (error) {
        throw toPlainError(error);
      }
    },
  };
}
