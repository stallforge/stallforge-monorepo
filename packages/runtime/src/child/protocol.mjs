// Rules for what the host accepts from a child. A child is untrusted code: every message is checked before it is used.
const isId = (value) => Number.isSafeInteger(value) && value >= 0;
const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

/** Returns null for a well-formed child message, otherwise a short reason. Never throws. */
export function childMessageProblem(message) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) return 'not an object';
  switch (message.t) {
    case 'ready':
      return Array.isArray(message.handlers) &&
        message.handlers.length <= 256 &&
        message.handlers.every((name) => isText(name, 128))
        ? null
        : 'bad ready';
    case 'failed':
      return isText(message.code, 64) && typeof message.message === 'string' ? null : 'bad failed';
    case 'call':
      return isId(message.id) && isText(message.m, 64) && Array.isArray(message.a) ? null : 'bad sdk call';
    case 'ret':
      return isId(message.id) && typeof message.ok === 'boolean' ? null : 'bad reply';
    case 'pong':
      return isId(message.n) ? null : 'bad pong';
    case 'denied':
      return isText(message.capability, 64) && isText(message.method, 64) ? null : 'bad denied';
    case 'log':
      return typeof message.text === 'string' ? null : 'bad log';
    default:
      return 'unknown message type';
  }
}
