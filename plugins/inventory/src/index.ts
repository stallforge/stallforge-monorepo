import type { Plain, PluginContext, PluginModule } from '#sdk';
import {
  extendHold as extendHoldForAttempt,
  fail,
  holdSeconds,
  type LevelInput,
  parseHoldLines,
  reserveHold,
  setLevel,
  settleHold,
} from './allocate.ts';
import { DEFAULT_SWEEP_LIMIT, expireHolds } from './expiry.ts';
import { totalFor } from './lowstock.ts';
import { parseRestock, restock as restockStock } from './restock.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const PAGE_CAP = 100;

const isRecord = (value: unknown): value is Record<string, Plain> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function attemptOf(input: Record<string, Plain>): string {
  const attempt = input.attempt_id;
  if (typeof attempt !== 'string' || attempt === '' || attempt.length > 200) {
    throw fail('bad_input', 'attempt_id is required');
  }
  return attempt;
}

function instantOf(value: unknown): Date {
  if (value === undefined || value === null) return new Date();
  const parsed = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(parsed.getTime())) throw fail('bad_input', 'now must be an ISO timestamp');
  return parsed;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function nonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw fail('bad_input', `${label} must be a non-negative integer`);
  }
  return value;
}

function queryText(request: Record<string, Plain>, key: string): string | null {
  const query = isRecord(request.query) ? request.query : null;
  if (query === null) return null;
  const value = query[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

async function listByVariant(ctx: PluginContext, table: string, variantId: string | null): Promise<Plain> {
  if (variantId === null) throw fail('bad_input', 'variant_id is required');
  const page = await ctx.sdk.data.list({
    table,
    where: { variant_id: variantId },
    limit: PAGE_CAP,
  });
  return { status: 200, body: { items: page.items as Plain[] } };
}

/** Seed on first data use. Activate runs before Postgres has declared this plugin's tables. */
async function ensureMainLocation(ctx: PluginContext): Promise<void> {
  await ctx.sdk.data.insert_if_absent({
    table: 'locations',
    key: ['name'],
    row: { name: 'main', priority: 0, active: true },
  });
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async reserve(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const kind = input.kind === undefined ? 'checkout' : input.kind;
    if (kind !== 'checkout' && kind !== 'pending') throw fail('bad_input', 'kind must be checkout or pending');
    const override = typeof input.hold_seconds === 'number' ? input.hold_seconds : undefined;
    if (input.hold_seconds !== undefined && override === undefined) {
      throw fail('bad_input', 'hold_seconds must be a number');
    }
    const seconds = await holdSeconds(ctx.sdk, kind, override);
    const expiresAt = new Date(instantOf(input.now).getTime() + seconds * 1000).toISOString();
    return (await reserveHold(ctx.sdk, {
      attempt_id: attemptOf(input),
      lines: parseHoldLines(input.lines),
      expires_at: expiresAt,
    })) as unknown as Plain;
  },

  async release(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    return (await settleHold(ctx.sdk, attemptOf(input), 'released')).result as unknown as Plain;
  },

  async commit(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    return (await settleHold(ctx.sdk, attemptOf(input), 'committed')).result as unknown as Plain;
  },

  /** Service: lengthen a held attempt for checkout or pending payment waits. */
  async extendHold(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const kind = input.kind;
    if (kind !== 'checkout' && kind !== 'pending') throw fail('bad_input', 'kind must be checkout or pending');
    return (await extendHoldForAttempt(ctx.sdk, {
      attempt_id: attemptOf(input),
      kind,
      now: instantOf(input.now),
    })) as unknown as Plain;
  },

  /** Service: tests and callers may pass `now`. */
  async sweepExpired(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const limit = typeof input.limit === 'number' ? input.limit : DEFAULT_SWEEP_LIMIT;
    return (await expireHolds(ctx.sdk, instantOf(input.now), limit)) as unknown as Plain;
  },

  /** Job: the clock only. Any input is ignored. */
  async expireHoldsJob(_input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    return (await expireHolds(ctx.sdk, new Date())) as unknown as Plain;
  },

  /** Service: put returned or cancelled units back on one level, once per ref. */
  async restock(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const result = await restockStock(ctx.sdk, parseRestock(isRecord(input) ? input : {}));
    return {
      restocked: result.restocked,
      replayed: result.replayed,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    };
  },

  async putLevel(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const body = isRecord(request.body) ? request.body : null;
    if (body === null) throw fail('bad_input', 'the body must be an object');
    for (const key of Object.keys(body)) {
      if (!['variant_id', 'location_id', 'available', 'manage_inventory', 'allow_backorder'].includes(key)) {
        throw fail('bad_input', `unknown field ${key}`);
      }
    }
    if (typeof body.variant_id !== 'string' || body.variant_id === '') {
      throw fail('bad_input', 'variant_id is required');
    }
    if (typeof body.available !== 'number' || !Number.isSafeInteger(body.available) || body.available < 0) {
      throw fail('bad_input', 'available must be a non-negative integer');
    }
    for (const flag of ['manage_inventory', 'allow_backorder'] as const) {
      if (body[flag] !== undefined && typeof body[flag] !== 'boolean') {
        throw fail('bad_input', `${flag} must be true or false`);
      }
    }
    const level: LevelInput = {
      variant_id: body.variant_id,
      location_id: typeof body.location_id === 'string' && body.location_id !== '' ? body.location_id : 'main',
      available: body.available,
      ...(typeof body.manage_inventory === 'boolean' ? { manage_inventory: body.manage_inventory } : {}),
      ...(typeof body.allow_backorder === 'boolean' ? { allow_backorder: body.allow_backorder } : {}),
    };
    await setLevel(ctx.sdk, level);
    return {
      status: 200,
      body: {
        variant_id: level.variant_id,
        location_id: level.location_id,
        available: level.available,
        manage_inventory: level.manage_inventory ?? true,
        allow_backorder: level.allow_backorder ?? false,
      },
    };
  },

  async getLevels(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    return listByVariant(ctx, 'levels', queryText(request, 'variant_id'));
  },

  async getMovements(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    return listByVariant(ctx, 'movements', queryText(request, 'variant_id'));
  },

  async putLocation(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const body = isRecord(request.body) ? request.body : null;
    if (body === null) throw fail('bad_input', 'the body must be an object');
    const name = textOf(body.name, 'name');
    const priority = nonNegInt(body.priority, 'priority');
    const active = body.active !== false;
    const existing = await ctx.sdk.data.list({ table: 'locations', where: { name }, limit: 1 });
    const row = existing.items[0] as Row | undefined;
    if (row) {
      const updated = (await ctx.sdk.data.update({
        table: 'locations',
        id: row.id,
        patch: { priority, active },
        expected_version: row.version,
      })) as Row;
      return { status: 200, body: updated };
    }
    const created = (await ctx.sdk.data.insert({
      table: 'locations',
      row: { name, priority, active },
    })) as Row;
    return { status: 201, body: created };
  },

  async getLocations(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const page = await ctx.sdk.data.list({ table: 'locations', limit: PAGE_CAP });
    return { status: 200, body: { items: page.items as Plain[] } };
  },

  async putThreshold(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    const body = isRecord(request.body) ? request.body : null;
    if (body === null) throw fail('bad_input', 'the body must be an object');
    for (const key of Object.keys(body)) {
      if (!['variant_id', 'low_stock_threshold'].includes(key)) {
        throw fail('bad_input', `unknown field ${key}`);
      }
    }
    const variantId = textOf(body.variant_id, 'variant_id');
    if (body.low_stock_threshold === null) {
      const found = await ctx.sdk.data.list({ table: 'thresholds', where: { variant_id: variantId }, limit: 1 });
      const row = found.items[0] as Row | undefined;
      if (row !== undefined) await ctx.sdk.data.delete({ table: 'thresholds', id: row.id });
      return { status: 200, body: { variant_id: variantId, low_stock_threshold: null } };
    }
    const threshold = nonNegInt(body.low_stock_threshold, 'low_stock_threshold');
    const total = await totalFor(ctx.sdk, variantId);
    const isLow = total <= threshold;
    const found = await ctx.sdk.data.list({ table: 'thresholds', where: { variant_id: variantId }, limit: 1 });
    const row = found.items[0] as Row | undefined;
    if (row !== undefined) {
      await ctx.sdk.data.adjust({
        table: 'thresholds',
        id: row.id,
        set: { low_stock_threshold: threshold, is_low: isLow },
      });
    } else {
      await ctx.sdk.data.insert({
        table: 'thresholds',
        row: { variant_id: variantId, low_stock_threshold: threshold, is_low: isLow },
      });
    }
    return { status: 200, body: { variant_id: variantId, low_stock_threshold: threshold, is_low: isLow } };
  },

  async getThresholds(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureMainLocation(ctx);
    return listByVariant(ctx, 'thresholds', queryText(request, 'variant_id'));
  },
};
