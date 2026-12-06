// SDK-facing inbound events area for createHostAreas({ areas: { inbound } }): a once-only claim for a provider event.
// The source is always the calling plugin, so one plugin cannot claim or probe another plugin's events. The scope (tenant
// and store) comes from the inbound instance, never from the caller.
import { HostError } from './errors.mjs';

const MAX_EVENT_ID = 200;

export function createInboundArea({ inbound }) {
  return {
    async call(plugin, method, args) {
      if (method !== 'once') throw new HostError('unknown_method', `method inbound.${method} does not exist`);
      const input = Array.isArray(args) && args.length === 1 ? args[0] : null;
      if (input === null || typeof input !== 'object' || Array.isArray(input))
        throw new HostError('bad_input', 'inbound calls take one input object');
      const keys = Object.keys(input);
      if (keys.length !== 1 || keys[0] !== 'event_id')
        throw new HostError('bad_input', 'the input holds event_id and nothing else');
      const id = input.event_id;
      if (typeof id !== 'string' || id.length < 1 || id.length > MAX_EVENT_ID)
        throw new HostError('bad_input', `event_id must be 1 to ${MAX_EVENT_ID} characters`);
      // The prefix keeps plugin claims apart from the provider-named sources core code claims under.
      const { first } = await inbound.once(`plugin:${plugin}`, id);
      return { first };
    },
  };
}
