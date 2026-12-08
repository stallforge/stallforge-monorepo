import type { Plain, Sdk } from '#sdk';
import type { HoldRequestLine, Level, Location } from './allocate.ts';

export const SLOT = 'allocation-strategy';

export type StrategyLine = { line_id: string; sku: string; quantity: number };
export type StrategyLocation = { location_id: string; priority: number; available: Record<string, number> };
export type StrategyInput = { order_id: string; lines: StrategyLine[]; locations: StrategyLocation[] };
export type StrategyAllocation = { line_id: string; location_id: string | null; quantity: number };
export type StrategyOutput = { allocations: StrategyAllocation[]; unfulfilled: string[] };
export type Chosen = ReadonlyMap<string, string | null>;

function refuse(reason: string, message: string, cause?: unknown): Error {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), {
    code: 'unavailable',
    details: { reason },
  });
}

const byId = (a: { location_id: string }, b: { location_id: string }) =>
  a.location_id < b.location_id ? -1 : a.location_id > b.location_id ? 1 : 0;

/** The built-in default: lowest priority number first, ties by location id, whole lines only, stock counted down. */
export function allocateByPriority(input: StrategyInput): StrategyOutput {
  const ordered = [...input.locations].sort((a, b) => a.priority - b.priority || byId(a, b));
  const stock = new Map(ordered.map((place) => [place.location_id, { ...place.available }]));
  const allocations: StrategyAllocation[] = [];
  const unfulfilled: string[] = [];
  for (const line of input.lines) {
    const spot = ordered.find((place) => (stock.get(place.location_id)?.[line.sku] ?? 0) >= line.quantity);
    const left = spot === undefined ? undefined : stock.get(spot.location_id);
    if (spot !== undefined && left !== undefined) {
      left[line.sku] = (left[line.sku] ?? 0) - line.quantity;
      allocations.push({ line_id: line.line_id, location_id: spot.location_id, quantity: line.quantity });
    } else {
      allocations.push({ line_id: line.line_id, location_id: null, quantity: 0 });
      unfulfilled.push(line.line_id);
    }
  }
  return { allocations, unfulfilled };
}

/** Builds the slot input from the hold's lines and the current locations and levels. */
export function buildInput(
  attemptId: string,
  lines: HoldRequestLine[],
  locations: Location[],
  levels: Level[],
): StrategyInput | null {
  const managed: StrategyLine[] = [];
  for (const line of lines) {
    const own = levels.filter((candidate) => candidate.variant_id === line.variant_id);
    if (own.length === 0) continue;
    if (own.some((candidate) => !candidate.manage_inventory)) continue;
    managed.push({ line_id: line.variant_id, sku: line.variant_id, quantity: line.quantity });
  }
  if (managed.length === 0) return null;

  const active = locations.filter((place) => place.active);
  const places: StrategyLocation[] = active.map((place) => {
    const available: Record<string, number> = {};
    for (const level of levels) {
      if (level.location_id !== place.name) continue;
      available[level.variant_id] = Math.max(level.available, 0);
    }
    return { location_id: place.name, priority: place.priority, available };
  });

  return { order_id: attemptId, lines: managed, locations: places };
}

/** Checks a strategy answer and returns a map of variant id to location name or null. */
export function readChoices(input: StrategyInput, output: StrategyOutput): Chosen {
  const lineIds = input.lines.map((line) => line.line_id);
  const lineById = new Map(input.lines.map((line) => [line.line_id, line]));
  const placeById = new Map(input.locations.map((place) => [place.location_id, place]));

  if (!Array.isArray(output.allocations) || !Array.isArray(output.unfulfilled)) {
    throw refuse('allocation_strategy_invalid', 'the allocation strategy returned a bad shape');
  }
  if (output.allocations.length !== lineIds.length) {
    throw refuse('allocation_strategy_invalid', 'the allocation strategy must return one entry per line');
  }

  const seen = new Set<string>();
  const unfulfilled = new Set(output.unfulfilled);
  const chosen = new Map<string, string | null>();

  for (const allocation of output.allocations) {
    if (typeof allocation !== 'object' || allocation === null) {
      throw refuse('allocation_strategy_invalid', 'the allocation strategy returned a bad allocation');
    }
    const { line_id: lineId, location_id: locationId, quantity } = allocation;
    if (typeof lineId !== 'string' || !lineById.has(lineId)) {
      throw refuse('allocation_strategy_invalid', 'the allocation strategy named an unknown line');
    }
    if (seen.has(lineId)) {
      throw refuse('allocation_strategy_invalid', 'the allocation strategy duplicated a line');
    }
    seen.add(lineId);

    const line = lineById.get(lineId);
    if (line === undefined) {
      throw refuse('allocation_strategy_invalid', 'the allocation strategy named an unknown line');
    }

    if (locationId === null) {
      if (quantity !== 0) {
        throw refuse('allocation_strategy_invalid', 'an unserved line must have quantity 0');
      }
      if (!unfulfilled.has(lineId)) {
        throw refuse('allocation_strategy_invalid', 'an unserved line must appear in unfulfilled');
      }
      chosen.set(lineId, null);
      continue;
    }

    if (typeof locationId !== 'string' || !placeById.has(locationId)) {
      throw refuse('allocation_strategy_invalid', 'the allocation strategy named an unknown location');
    }
    if (quantity !== line.quantity) {
      throw refuse('allocation_strategy_invalid', 'the allocation strategy must reserve the full line quantity');
    }
    if (quantity === 0) {
      throw refuse('allocation_strategy_invalid', 'a served line must have a positive quantity');
    }
    const place = placeById.get(locationId);
    if (place === undefined || (place.available[line.sku] ?? 0) < quantity) {
      throw refuse('allocation_strategy_invalid', 'the named location does not hold enough stock');
    }
    if (unfulfilled.has(lineId)) {
      throw refuse('allocation_strategy_invalid', 'a served line must not appear in unfulfilled');
    }
    chosen.set(lineId, locationId);
  }

  if (seen.size !== lineIds.length) {
    throw refuse('allocation_strategy_invalid', 'the allocation strategy omitted a line');
  }
  for (const id of unfulfilled) {
    if (!chosen.has(id) || chosen.get(id) !== null) {
      throw refuse('allocation_strategy_invalid', 'unfulfilled disagrees with the allocations');
    }
  }
  if (unfulfilled.size !== [...chosen.values()].filter((value) => value === null).length) {
    throw refuse('allocation_strategy_invalid', 'unfulfilled disagrees with the allocations');
  }

  return chosen;
}

const NO_PROVIDER = 'no plugin claims slot';

/** True only for the host's answer when nobody holds the slot. The SDK has no direct "is it claimed" call. */
function unclaimed(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'not_found' && typeof message === 'string' && message.startsWith(NO_PROVIDER);
}

/** Ask the strategy plugin, if one is loaded. null means no plugin claims the slot or nothing needs a choice. */
export async function chooseLocations(
  sdk: Sdk,
  attemptId: string,
  lines: HoldRequestLine[],
  locations: Location[],
  levels: Level[],
): Promise<Chosen | null> {
  const input = buildInput(attemptId, lines, locations, levels);
  if (input === null) return null;
  let output: StrategyOutput;
  try {
    output = (await sdk.slots.call({
      slot: SLOT,
      handler: 'allocate',
      input: input as unknown as Plain,
    })) as unknown as StrategyOutput;
  } catch (error) {
    if (unclaimed(error)) return null;
    throw refuse('allocation_strategy_failed', 'the allocation strategy did not answer', error);
  }
  return readChoices(input, output);
}
