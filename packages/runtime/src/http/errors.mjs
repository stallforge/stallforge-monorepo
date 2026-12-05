// Every failure leaves through this module; codes come from the closed list in the contracts package.
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };

export const ERROR_STATUS = Object.freeze(Object.fromEntries(errorCodes.codes.map((e) => [e.code, e.status])));
export const isListedCode = (code) => typeof code === 'string' && Object.hasOwn(ERROR_STATUS, code);

export class HttpError extends Error {
  constructor(code, message, { details = null, headers = {} } = {}) {
    if (!isListedCode(code)) throw new TypeError(`error code is not in the closed list: ${String(code)}`);
    super(message);
    Object.assign(this, { name: 'HttpError', code, status: ERROR_STATUS[code], details, headers });
  }
}

// A domain Error that already carries a listed code keeps it; anything else becomes a generic internal error.
export function toHttpError(error) {
  if (error instanceof HttpError) return error;
  if (error instanceof Error && isListedCode(error.code) && error.code !== 'internal_error') {
    const details = error.details !== null && typeof error.details === 'object' ? error.details : null;
    return new HttpError(error.code, String(error.message).slice(0, 2000), { details });
  }
  return new HttpError('internal_error', 'The server failed to handle this request.');
}
