// SDK-facing numbers area for createHostAreas({ areas: { numbers } }).
import { HostError } from '../host/errors.mjs';
import { NumberError } from './series.mjs';

const NAME = /^[a-z][a-z0-9_.-]{0,63}$/;

export function createNumbersArea({ numbers, scope }) {
  return {
    async call(plugin, method, args) {
      const input = args?.[0];
      if (method !== 'allocate' && method !== 'void')
        throw new HostError('unknown_method', `method numbers.${method} does not exist`);
      if (input === null || typeof input !== 'object')
        throw new HostError('bad_input', 'numbers calls take one input object');
      if (!NAME.test(input.series ?? '') || !NAME.test(input.document_type ?? ''))
        throw new HostError('bad_input', 'series and document_type are not valid names');
      if (typeof input.document_id !== 'string' || input.document_id.length < 1 || input.document_id.length > 200)
        throw new HostError('bad_input', 'document_id must be 1 to 200 characters');
      const where = scope(plugin);
      try {
        if (method === 'allocate') return await numbers.allocateStandalone(where, input);
        if (typeof input.number !== 'string' || input.number.length < 1 || input.number.length > 100)
          throw new HostError('bad_input', 'number must be the issued formatted value');
        if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 200))
          throw new HostError('bad_input', 'reason must be text up to 200 characters');
        return await numbers.voidStandalone(where, input);
      } catch (error) {
        const err = /** @type {{ name?: string, code?: string, message?: string, details?: object | null }} */ (error);
        if (error instanceof NumberError || err?.name === 'NumberError')
          throw new HostError(err.code ?? 'internal_error', err.message ?? 'numbers failed', err.details ?? null);
        throw error;
      }
    },
  };
}
