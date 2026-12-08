// The save flow as a pure state machine driven by what the server answers. It holds no form values: the member's edits live
// in the form state and are never touched here, so no state can discard them.
import { errorsOf, type ServerError } from './errors.ts';

export type ServerSide = { version: string; values: Readonly<Record<string, unknown>> } | null;
export type SaveState =
  | { status: 'idle' }
  | { status: 'validating' }
  | { status: 'saving' }
  | { status: 'saved' }
  | { status: 'conflict'; server: ServerSide }
  | { status: 'invalid'; errors: readonly ServerError[] }
  | { status: 'offline' }
  | { status: 'forbidden' }
  | { status: 'failed'; httpStatus: number };

export type SaveEvent =
  | { type: 'save' }
  | { type: 'validate' }
  | { type: 'answer'; op: 'save' | 'validate'; status: number; body: unknown }
  | { type: 'server-loaded'; server: NonNullable<ServerSide> }
  | { type: 'edit' }
  | { type: 'keep-editing' }
  | { type: 'reload' }
  | { type: 'online' };

export const INITIAL: SaveState = { status: 'idle' };

const busy = (s: SaveState) => s.status === 'validating' || s.status === 'saving';

export function nextSave(state: SaveState, event: SaveEvent): SaveState {
  switch (event.type) {
    case 'save':
      // A second press while a request is out, a conflict that is still open, a refused role and a lost connection all ignore the press.
      return busy(state) || state.status === 'conflict' || state.status === 'forbidden' || state.status === 'offline'
        ? state
        : { status: 'saving' };
    case 'validate':
      return busy(state) || state.status === 'conflict' || state.status === 'forbidden' || state.status === 'offline'
        ? state
        : { status: 'validating' };
    case 'edit':
      // The member keeps typing: a result line is stale. A conflict stays open until the member picks a way out.
      return state.status === 'saved' || state.status === 'invalid' || state.status === 'failed'
        ? { status: 'idle' }
        : state;
    case 'server-loaded':
      return state.status === 'conflict' ? { status: 'conflict', server: event.server } : state;
    case 'keep-editing':
    case 'reload':
      return state.status === 'conflict' ? { status: 'idle' } : state;
    case 'online':
      return state.status === 'offline' ? { status: 'idle' } : state;
    case 'answer': {
      if (event.op === 'validate' && state.status !== 'validating') return state;
      if (event.op === 'save' && state.status !== 'saving') return state;
      const { status, body } = event;
      if (status === 0) return { status: 'offline' };
      if (status === 403) return { status: 'forbidden' };
      if (status === 409) return { status: 'conflict', server: null };
      if (event.op === 'validate' && status === 200) {
        const errors = errorsOf(body);
        return errors.length === 0 ? { status: 'idle' } : { status: 'invalid', errors };
      }
      if (status === 200) return { status: 'saved' };
      if (status === 400 || status === 422) {
        const errors = errorsOf(body);
        return errors.length > 0 ? { status: 'invalid', errors } : { status: 'failed', httpStatus: status };
      }
      return { status: 'failed', httpStatus: status };
    }
  }
}

/** The save button is enabled only here: never while a request is out, never read-only, never offline, never in an open conflict. */
export const canSave = (state: SaveState, readonly: boolean, dirty: boolean) =>
  !readonly &&
  dirty &&
  !busy(state) &&
  state.status !== 'conflict' &&
  state.status !== 'forbidden' &&
  state.status !== 'offline';
