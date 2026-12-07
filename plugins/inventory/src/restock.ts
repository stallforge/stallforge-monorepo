import type { Plain, Sdk } from '#sdk';
import { announce, errorCode, fail, isRace } from './allocate.ts';

type Row = { id: string; version: number } & Record<string, Plain>;
type Operation = Parameters<Sdk['data']['batch']>[0]['operations'][number];

const KEYS = ['variant_id', 'location_id', 'quantity', 'ref', 'reason'];
const REASONS = ['return', 'cancel', 'restock'];
const MAX_QUANTITY = 1_000_000_000;
const MAX_ATTEMPTS = 3;

export type RestockInput = {
  variant_id: string;
  location_id: string;
  quantity: number;
  ref: string;
  reason: string;
};
export type RestockResult = { restocked: boolean; replayed: boolean; reason?: string };

function textOf(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw fail('bad_input', `${label} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
}

export function parseRestock(input: Record<string, Plain>): RestockInput {
  for (const key of Object.keys(input)) {
    if (!KEYS.includes(key)) throw fail('bad_input', `unknown field ${key}`);
  }
  const quantity = input.quantity;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    throw fail('bad_input', `quantity must be an integer from 1 to ${MAX_QUANTITY}`);
  }
  const reason = input.reason === undefined ? 'return' : input.reason;
  if (typeof reason !== 'string' || !REASONS.includes(reason)) {
    throw fail('bad_input', `reason must be one of ${REASONS.join(', ')}`);
  }
  return {
    variant_id: textOf(input.variant_id, 'variant_id', 200),
    location_id: textOf(input.location_id, 'location_id', 200),
    quantity,
    ref: textOf(input.ref, 'ref', 200),
    reason,
  };
}

/** One batch: the ref row, the level increase and the ledger row succeed or fail together. */
export async function restock(sdk: Sdk, request: RestockInput): Promise<RestockResult> {
  const seen = async () =>
    (await sdk.data.list({ table: 'restock_refs', where: { ref: request.ref }, limit: 1 })).items.length > 0;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (await seen()) return { restocked: true, replayed: true };
    const places = await sdk.data.list({ table: 'locations', where: { name: request.location_id }, limit: 1 });
    if (places.items.length === 0) {
      throw fail('not_found', `location ${request.location_id} does not exist`, { location_id: request.location_id });
    }
    const found = await sdk.data.list({
      table: 'levels',
      where: { variant_id: request.variant_id, location_id: request.location_id },
      limit: 1,
    });
    const level = found.items[0] as Row | undefined;
    if (level === undefined) {
      throw fail('not_found', `variant ${request.variant_id} has no level at ${request.location_id}`, {
        variant_id: request.variant_id,
        location_id: request.location_id,
      });
    }
    if (level.manage_inventory === false) return { restocked: false, replayed: false, reason: 'not_managed' };
    const operations: Operation[] = [
      {
        op: 'insert',
        table: 'restock_refs',
        row: {
          ref: request.ref,
          variant_id: request.variant_id,
          location_id: request.location_id,
          quantity: request.quantity,
        },
      },
      { op: 'adjust', table: 'levels', id: level.id, add: { available: request.quantity } },
      {
        op: 'insert',
        table: 'movements',
        row: {
          variant_id: request.variant_id,
          location_id: request.location_id,
          delta: request.quantity,
          reason: request.reason,
          ref: request.ref,
        },
      },
    ];
    try {
      await sdk.data.batch({ operations });
    } catch (error) {
      if (isRace(error) || errorCode(error) === 'conflict') {
        if (await seen()) return { restocked: true, replayed: true };
        continue;
      }
      throw error;
    }
    await announce(sdk, [request.variant_id]);
    return { restocked: true, replayed: false };
  }
  throw fail('conflict', `restock ${request.ref} kept racing; retry the call`, { ref: request.ref });
}
