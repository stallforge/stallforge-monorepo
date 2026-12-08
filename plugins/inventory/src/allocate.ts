import type { Plain, Sdk } from '#sdk';
import { evaluateLowStock } from './lowstock.ts';
import { type Chosen, chooseLocations } from './strategy.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;
type BatchInput = Parameters<Sdk['data']['batch']>[0];
type Operation = BatchInput['operations'][number];
type Where = NonNullable<Parameters<Sdk['data']['list']>[0]['where']>;

/** A batch takes 50 operations and each held line needs three (adjust, reservation, movement). */
export const MAX_LINES_PER_HOLD = 16;
const MAX_ATTEMPTS = 3;

export const DEFAULT_HOLD_SECONDS = { checkout: 900, pending: 259200 } as const;

export type Location = { name: string; priority: number; active: boolean };
export type Level = {
  id: string;
  variant_id: string;
  location_id: string;
  available: number;
  manage_inventory: boolean;
  allow_backorder: boolean;
};
export type HoldRequestLine = { variant_id: string; quantity: number };
export type Pick = {
  variant_id: string;
  quantity: number;
  level_id: string;
  location_id: string;
  backorder: boolean;
};
export type HoldPlan = { ok: true; picks: Pick[] } | { ok: false; variant_id: string };
export type HoldLine = { variant_id: string; location_id: string; quantity: number; backorder: boolean };
export type HoldState = 'none' | 'held' | 'released' | 'committed';
export type HoldResult = {
  attempt_id: string;
  state: HoldState;
  expires_at: string | null;
  lines: HoldLine[];
};

export function fail(
  code: string,
  message: string,
  details: Record<string, Plain> | null = null,
  cause?: unknown,
): Error {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), {
    code,
    details,
  });
}

export function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return typeof error.code === 'string' ? error.code : null;
}

function batchIndex(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('details' in error)) return null;
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('batch_index' in details)) return null;
  return typeof details.batch_index === 'number' ? details.batch_index : null;
}

/** Another writer changed a row between our read and our guarded write. The read was only a hint. */
export const isRace = (error: unknown): boolean => {
  const code = errorCode(error);
  return code === 'precondition_failed' || code === 'version_conflict' || code === 'conflict';
};

function text(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== 'string') throw fail('internal_error', `column ${name} is not text`);
  return value;
}

function whole(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== 'number') throw fail('internal_error', `column ${name} is not an integer`);
  return value;
}

const toLocation = (row: Row): Location => ({
  name: text(row, 'name'),
  priority: whole(row, 'priority'),
  active: row.active === true,
});

const toLevel = (row: Row): Level => ({
  id: row.id,
  variant_id: text(row, 'variant_id'),
  location_id: text(row, 'location_id'),
  available: whole(row, 'available'),
  manage_inventory: row.manage_inventory === true,
  allow_backorder: row.allow_backorder === true,
});

async function listAll(sdk: Sdk, table: string, where?: Where): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await sdk.data.list({
      table,
      ...(where === undefined ? {} : { where }),
      limit: 200,
      cursor,
    });
    rows.push(...(page.items as Row[]));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rows;
}

export function mergeLines(lines: HoldRequestLine[]): HoldRequestLine[] {
  const totals = new Map<string, number>();
  for (const line of lines) totals.set(line.variant_id, (totals.get(line.variant_id) ?? 0) + line.quantity);
  return [...totals]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([variant_id, quantity]) => ({ variant_id, quantity }));
}

/** Levels and locations in, operations out. The levels are a hint: the guard in the batch decides. */
export function planHold(lines: HoldRequestLine[], locations: Location[], levels: Level[], chosen?: Chosen): HoldPlan {
  const rank = new Map<string, number>();
  [...locations]
    .filter((place) => place.active)
    .sort((a, b) => a.priority - b.priority || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .forEach((place, index) => {
      rank.set(place.name, index);
    });
  const picks: Pick[] = [];
  for (const line of mergeLines(lines)) {
    const own = levels.filter((candidate) => candidate.variant_id === line.variant_id);
    if (own.some((candidate) => !candidate.manage_inventory)) continue;
    const ranked = own
      .filter((candidate) => rank.has(candidate.location_id))
      .sort((a, b) => (rank.get(a.location_id) ?? 0) - (rank.get(b.location_id) ?? 0));
    let fit: Level | undefined;
    if (chosen?.has(line.variant_id)) {
      const named = chosen.get(line.variant_id);
      if (named === null || named === undefined) {
        fit = undefined;
      } else {
        fit = ranked.find((candidate) => candidate.location_id === named && candidate.available >= line.quantity);
      }
    } else {
      fit = ranked.find((candidate) => candidate.available >= line.quantity);
    }
    const picked = fit ?? ranked.find((candidate) => candidate.allow_backorder);
    if (picked === undefined) return { ok: false, variant_id: line.variant_id };
    picks.push({
      variant_id: line.variant_id,
      quantity: line.quantity,
      level_id: picked.id,
      location_id: picked.location_id,
      backorder: fit === undefined,
    });
  }
  return { ok: true, picks };
}

export function holdOperations(picks: Pick[], attemptId: string, expiresAt: string): Operation[] {
  const operations: Operation[] = [];
  for (const pick of picks) {
    operations.push({
      op: 'adjust',
      table: 'levels',
      id: pick.level_id,
      ...(pick.backorder ? {} : { require: [{ field: 'available', op: 'gte' as const, value: pick.quantity }] }),
      add: { available: -pick.quantity },
    });
    operations.push({
      op: 'insert',
      table: 'reservations',
      row: {
        attempt_id: attemptId,
        variant_id: pick.variant_id,
        location_id: pick.location_id,
        quantity: pick.quantity,
        state: 'held',
        expires_at: expiresAt,
        backorder: pick.backorder,
      },
    });
    operations.push({
      op: 'insert',
      table: 'movements',
      row: {
        variant_id: pick.variant_id,
        location_id: pick.location_id,
        delta: -pick.quantity,
        reason: 'reserve',
        ref: attemptId,
      },
    });
  }
  return operations;
}

export function summarize(attemptId: string, rows: Row[]): HoldResult {
  const states = rows.map((row) => text(row, 'state'));
  let state: HoldState = 'none';
  if (rows.length > 0) {
    if (states.includes('held')) state = 'held';
    else if (states.includes('released')) state = 'released';
    else state = 'committed';
  }
  const lines = rows
    .map((row) => ({
      variant_id: text(row, 'variant_id'),
      location_id: text(row, 'location_id'),
      quantity: whole(row, 'quantity'),
      backorder: row.backorder === true,
    }))
    .sort((a, b) => (a.variant_id < b.variant_id ? -1 : a.variant_id > b.variant_id ? 1 : 0));
  return {
    attempt_id: attemptId,
    state,
    expires_at: rows[0] === undefined ? null : text(rows[0], 'expires_at'),
    lines,
  };
}

/** One event per variant, after the batch succeeded, carrying the total across locations. */
export async function announce(sdk: Sdk, variantIds: string[]): Promise<void> {
  const distinct = [...new Set(variantIds)];
  if (distinct.length === 0) return;
  const rows = await listAll(sdk, 'levels', { variant_id: { in: distinct } });
  for (const variantId of distinct) {
    const total = rows
      .filter((row) => text(row, 'variant_id') === variantId)
      .reduce((sum, row) => sum + whole(row, 'available'), 0);
    await sdk.events.emit('stock.changed', { variant_id: variantId, available: total });
    await evaluateLowStock(sdk, variantId, total);
  }
}

export function parseHoldLines(value: unknown): HoldRequestLine[] {
  if (!Array.isArray(value) || value.length === 0) throw fail('bad_input', 'lines must be a non-empty list');
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw fail('bad_input', `line ${index} must be an object`);
    }
    const variant = 'variant_id' in entry ? entry.variant_id : undefined;
    const quantity = 'quantity' in entry ? entry.quantity : undefined;
    if (typeof variant !== 'string' || variant === '') throw fail('bad_input', `line ${index} needs a variant_id`);
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) {
      throw fail('bad_input', `line ${index} needs a positive integer quantity`, { variant_id: variant });
    }
    return { variant_id: variant, quantity };
  });
}

export async function holdSeconds(sdk: Sdk, kind: 'checkout' | 'pending', override?: number): Promise<number> {
  if (override !== undefined) {
    if (!Number.isSafeInteger(override) || override < 1) {
      throw fail('bad_input', 'hold_seconds must be a positive integer');
    }
    return override;
  }
  const configured = await sdk.settings.get(kind === 'pending' ? 'hold_pending_seconds' : 'hold_checkout_seconds');
  return typeof configured === 'number' && Number.isSafeInteger(configured) && configured >= 1
    ? configured
    : DEFAULT_HOLD_SECONDS[kind];
}

export type ExtendHoldResult = {
  attempt_id: string;
  kind: 'checkout' | 'pending';
  extended: number;
  skipped: number;
  expires_at: string | null;
};

/**
 * Lengthens held reservations for an attempt (pending payments). Idempotent per kind:
 * a second call with the same kind does not move the clock. Never shortens a hold.
 * Only rows still in state `held` change; one version-guarded update per row.
 */
export async function extendHold(
  sdk: Sdk,
  input: { attempt_id: string; kind: 'checkout' | 'pending'; now?: Date },
): Promise<ExtendHoldResult> {
  const attemptId = input.attempt_id;
  const kind = input.kind;
  const seconds = await holdSeconds(sdk, kind);
  const from = input.now ?? new Date();
  const targetMs = from.getTime() + seconds * 1000;
  const targetIso = new Date(targetMs).toISOString();

  const rows = await listAll(sdk, 'reservations', { attempt_id: attemptId });
  if (rows.length === 0) throw fail('not_found', `no reservation for attempt ${attemptId}`);

  let extended = 0;
  let skipped = 0;
  const expiries: number[] = [];

  for (const first of rows) {
    let row = first;
    for (let tries = 0; ; tries += 1) {
      if (text(row, 'state') !== 'held') {
        skipped += 1;
        break;
      }
      if (row.hold_kind === kind) {
        expiries.push(Date.parse(text(row, 'expires_at')));
        skipped += 1;
        break;
      }
      const keep = Date.parse(text(row, 'expires_at')) >= targetMs;
      const patch: Record<string, string> = { hold_kind: kind };
      if (!keep) patch.expires_at = targetIso;
      try {
        const next = (await sdk.data.update({
          table: 'reservations',
          id: row.id,
          patch,
          expected_version: row.version,
        })) as Row;
        expiries.push(Date.parse(text(next, 'expires_at')));
        if (keep) skipped += 1;
        else extended += 1;
        break;
      } catch (error) {
        if (!isRace(error) || tries >= 1) throw error;
        row = (await sdk.data.get({ table: 'reservations', id: row.id })) as Row;
      }
    }
  }

  return {
    attempt_id: attemptId,
    kind,
    extended,
    skipped,
    expires_at: expiries.length > 0 ? new Date(Math.max(...expiries)).toISOString() : null,
  };
}

export async function reserveHold(
  sdk: Sdk,
  input: { attempt_id: string; lines: HoldRequestLine[]; expires_at: string },
): Promise<HoldResult> {
  const stored = async () => listAll(sdk, 'reservations', { attempt_id: input.attempt_id });
  const earlier = await stored();
  if (earlier.length > 0) return summarize(input.attempt_id, earlier);

  const lines = mergeLines(input.lines);
  if (lines.length > MAX_LINES_PER_HOLD) {
    throw fail('bad_input', `a hold takes at most ${MAX_LINES_PER_HOLD} different variants`);
  }
  const variantIds = lines.map((line) => line.variant_id);

  let shortVariant: string | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const locations = (await listAll(sdk, 'locations')).map(toLocation);
    const levels = (await listAll(sdk, 'levels', { variant_id: { in: variantIds } })).map(toLevel);
    const choices = await chooseLocations(sdk, input.attempt_id, lines, locations, levels);
    const plan = planHold(lines, locations, levels, choices ?? undefined);
    if (!plan.ok) {
      throw fail('conflict', `not enough stock for variant ${plan.variant_id}`, { variant_id: plan.variant_id });
    }
    if (plan.picks.length === 0) {
      return {
        attempt_id: input.attempt_id,
        state: 'held',
        expires_at: input.expires_at,
        lines: [],
      };
    }
    try {
      await sdk.data.batch({ operations: holdOperations(plan.picks, input.attempt_id, input.expires_at) });
    } catch (error) {
      const code = errorCode(error);
      if (code === 'precondition_failed') {
        const at = batchIndex(error);
        shortVariant = plan.picks[at === null ? 0 : Math.floor(at / 3)]?.variant_id ?? null;
        continue;
      }
      if (code === 'conflict') {
        const raced = await stored();
        if (raced.length > 0) return summarize(input.attempt_id, raced);
      }
      throw error;
    }
    await announce(
      sdk,
      plan.picks.map((pick) => pick.variant_id),
    );
    return summarize(input.attempt_id, await stored());
  }
  throw fail('conflict', `stock for variant ${shortVariant} changed while it was being held`, {
    variant_id: shortVariant,
  });
}

export async function settleHold(
  sdk: Sdk,
  attemptId: string,
  to: 'released' | 'committed',
  options: { expiredBefore?: number } = {},
): Promise<{ result: HoldResult; changed: number }> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const rows = await listAll(sdk, 'reservations', { attempt_id: attemptId });
    if (to === 'committed' && rows.some((row) => text(row, 'state') === 'released')) {
      throw fail('conflict', 'the hold was released before it was committed', {
        attempt_id: attemptId,
        reason: 'hold_released',
      });
    }
    const held = rows.filter((row) => {
      if (text(row, 'state') !== 'held') return false;
      return options.expiredBefore === undefined || Date.parse(text(row, 'expires_at')) < options.expiredBefore;
    });
    if (held.length === 0) return { result: summarize(attemptId, rows), changed: 0 };

    const levels =
      to === 'released'
        ? (await listAll(sdk, 'levels', { variant_id: { in: held.map((row) => text(row, 'variant_id')) } })).map(
            toLevel,
          )
        : [];
    const operations: Operation[] = [];
    for (const row of held) {
      const variantId = text(row, 'variant_id');
      const locationId = text(row, 'location_id');
      const quantity = whole(row, 'quantity');
      operations.push({
        op: 'update',
        table: 'reservations',
        id: row.id,
        patch: { state: to },
        expected_version: row.version,
      });
      if (to === 'released') {
        const target = levels.find(
          (candidate) => candidate.variant_id === variantId && candidate.location_id === locationId,
        );
        if (target === undefined) throw fail('internal_error', `no level for variant ${variantId} at ${locationId}`);
        operations.push({ op: 'adjust', table: 'levels', id: target.id, add: { available: quantity } });
      }
      operations.push({
        op: 'insert',
        table: 'movements',
        row: {
          variant_id: variantId,
          location_id: locationId,
          delta: to === 'released' ? quantity : 0,
          reason: to === 'released' ? 'release' : 'commit',
          ref: attemptId,
        },
      });
    }
    try {
      await sdk.data.batch({
        preconditions: held.map((row) => ({
          kind: 'version_is' as const,
          table: 'reservations',
          id: row.id,
          version: row.version,
        })),
        operations,
      });
    } catch (error) {
      if (isRace(error)) continue;
      throw error;
    }
    if (to === 'released')
      await announce(
        sdk,
        held.map((row) => text(row, 'variant_id')),
      );
    return {
      result: summarize(attemptId, await listAll(sdk, 'reservations', { attempt_id: attemptId })),
      changed: held.length,
    };
  }
  throw fail('conflict', 'the hold changed too often to settle', { attempt_id: attemptId });
}

export type LevelInput = {
  variant_id: string;
  location_id: string;
  available: number;
  manage_inventory?: boolean;
  allow_backorder?: boolean;
};

/** Sets stock by writing the difference as a guarded adjustment plus a ledger row, never by overwriting. */
export async function setLevel(sdk: Sdk, input: LevelInput): Promise<void> {
  const places = await sdk.data.list({ table: 'locations', where: { name: input.location_id }, limit: 1 });
  if (places.items.length === 0) {
    throw fail('not_found', `location ${input.location_id} does not exist`, { location_id: input.location_id });
  }
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const found = await sdk.data.list({
      table: 'levels',
      where: { variant_id: input.variant_id, location_id: input.location_id },
      limit: 1,
    });
    const existing = found.items[0] as Row | undefined;
    const movement = (delta: number): Operation => ({
      op: 'insert',
      table: 'movements',
      row: { variant_id: input.variant_id, location_id: input.location_id, delta, reason: 'set', ref: '' },
    });
    try {
      if (existing === undefined) {
        await sdk.data.batch({
          operations: [
            {
              op: 'insert',
              table: 'levels',
              row: {
                variant_id: input.variant_id,
                location_id: input.location_id,
                available: input.available,
                manage_inventory: input.manage_inventory ?? true,
                allow_backorder: input.allow_backorder ?? false,
              },
            },
            movement(input.available),
          ],
        });
      } else {
        const current = whole(existing, 'available');
        const delta = input.available - current;
        const flags = {
          ...(input.manage_inventory === undefined ? {} : { manage_inventory: input.manage_inventory }),
          ...(input.allow_backorder === undefined ? {} : { allow_backorder: input.allow_backorder }),
        };
        const operations: Operation[] = [
          {
            op: 'adjust',
            table: 'levels',
            id: existing.id,
            require: [{ field: 'available', op: 'eq', value: current }],
            add: { available: delta },
            ...(Object.keys(flags).length > 0 ? { set: flags } : {}),
          },
        ];
        if (delta !== 0) operations.push(movement(delta));
        await sdk.data.batch({ operations });
      }
    } catch (error) {
      if (isRace(error)) continue;
      throw error;
    }
    await announce(sdk, [input.variant_id]);
    return;
  }
  throw fail('conflict', `stock for variant ${input.variant_id} changed while it was being set`, {
    variant_id: input.variant_id,
  });
}
