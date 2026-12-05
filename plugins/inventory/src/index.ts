import type { Plain, PluginContext, PluginModule } from '#sdk';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const LOCATION = 'main';

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function boolOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function nonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw fail('bad_input', `${label} must be a non-negative integer`);
  }
  return value;
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw fail('bad_input', `${label} must be a positive integer`);
  }
  return value;
}

type HoldLine = { variant_id: string; quantity: number };

function parseLines(raw: unknown): HoldLine[] {
  if (!Array.isArray(raw) || raw.length === 0) throw fail('bad_input', 'lines must be a non-empty array');
  return raw.map((item, index) => {
    const row = asRecord(item);
    if (row === null) throw fail('bad_input', `lines[${index}] must be an object`);
    return {
      variant_id: textOf(row.variant_id, `lines[${index}].variant_id`),
      quantity: positiveInt(row.quantity, `lines[${index}].quantity`),
    };
  });
}

async function findLevel(ctx: PluginContext, variantId: string, locationId: string): Promise<Row | null> {
  const page = await ctx.sdk.data.list({
    table: 'levels',
    where: { variant_id: variantId, location_id: locationId },
    limit: 1,
  });
  return (page.items[0] as Row | undefined) ?? null;
}

async function reservationsFor(ctx: PluginContext, attemptId: string): Promise<Row[]> {
  const page = await ctx.sdk.data.list({
    table: 'reservations',
    where: { attempt_id: attemptId },
    limit: 200,
  });
  return page.items as Row[];
}

function clockMs(input: Record<string, Plain>): number {
  if (typeof input.now === 'string' && input.now !== '') {
    const parsed = Date.parse(input.now);
    if (Number.isNaN(parsed)) throw fail('bad_input', 'now must be an ISO 8601 timestamp');
    return parsed;
  }
  return Date.now();
}

function holdSecondsOf(input: Record<string, Plain>): number {
  if (input.hold_seconds === undefined || input.hold_seconds === null) return 900;
  return positiveInt(input.hold_seconds, 'hold_seconds');
}

function conflictVariant(variantId: string) {
  return fail('conflict', `stock hold failed for variant ${variantId}`, { variant_id: variantId });
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async putLevel(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const variantId = textOf(body.variant_id, 'variant_id');
    const locationId = typeof body.location_id === 'string' && body.location_id !== '' ? body.location_id : LOCATION;
    const existing = await findLevel(ctx, variantId, locationId);

    // Omit available to read the current row without changing stock.
    if (body.available === undefined) {
      if (existing === null) throw fail('not_found', `no level for variant ${variantId}`, { variant_id: variantId });
      return { status: 200, body: existing };
    }

    const available = nonNegInt(body.available, 'available');
    const manageInventory = boolOf(body.manage_inventory, true);
    const allowBackorder = boolOf(body.allow_backorder, false);

    if (existing) {
      const updated = (await ctx.sdk.data.update({
        table: 'levels',
        id: String(existing.id),
        patch: {
          available,
          manage_inventory: manageInventory,
          allow_backorder: allowBackorder,
        },
        expected_version: existing.version,
      })) as Row;
      return { status: 200, body: updated };
    }

    const created = (await ctx.sdk.data.insert({
      table: 'levels',
      row: {
        variant_id: variantId,
        location_id: locationId,
        available,
        manage_inventory: manageInventory,
        allow_backorder: allowBackorder,
      },
    })) as Row;
    return { status: 201, body: created };
  },

  async reserve(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const attemptId = textOf(body.attempt_id, 'attempt_id');
    const lines = parseLines(body.lines);
    const seconds = holdSecondsOf(body);
    const expiresAt = new Date(clockMs(body) + seconds * 1000).toISOString();
    const sorted = [...lines].sort((a, b) => a.variant_id.localeCompare(b.variant_id));

    type Target = { line: HoldLine; level: Row };
    const targets: Target[] = [];
    for (const line of sorted) {
      const level = await findLevel(ctx, line.variant_id, LOCATION);
      if (level === null) throw conflictVariant(line.variant_id);
      if (level.manage_inventory === false) continue;
      targets.push({ line, level });
    }

    if (targets.length > 0) {
      try {
        await ctx.sdk.data.batch({
          operations: [
            ...targets.map(({ line, level }) => ({
              op: 'adjust' as const,
              table: 'levels',
              id: String(level.id),
              require: [{ field: 'available', op: 'gte' as const, value: line.quantity }],
              add: { available: -line.quantity },
            })),
            ...targets.map(({ line }) => ({
              op: 'insert' as const,
              table: 'reservations',
              row: {
                attempt_id: attemptId,
                variant_id: line.variant_id,
                location_id: LOCATION,
                quantity: line.quantity,
                state: 'held',
                expires_at: expiresAt,
              },
            })),
          ],
        });
      } catch (error) {
        const err = error as { code?: string; details?: { batch_index?: number } };
        if (err.code === 'precondition_failed') {
          const index = err.details?.batch_index ?? 0;
          const variantId = targets[index]?.line.variant_id ?? targets[0]?.line.variant_id;
          if (variantId) throw conflictVariant(variantId);
        }
        throw error;
      }
    }

    return {
      state: 'held',
      attempt_id: attemptId,
      expires_at: expiresAt,
      lines: targets.map(({ line }) => ({
        variant_id: line.variant_id,
        location_id: LOCATION,
        quantity: line.quantity,
      })),
    };
  },

  async release(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const attemptId = textOf(body.attempt_id, 'attempt_id');
    const rows = (await reservationsFor(ctx, attemptId)).filter((row) => row.state === 'held');
    const operations: Array<Record<string, Plain>> = [];
    for (const row of rows) {
      const level = await findLevel(ctx, String(row.variant_id), String(row.location_id));
      if (level === null) throw fail('not_found', `no level for variant ${String(row.variant_id)}`);
      operations.push({
        op: 'adjust',
        table: 'levels',
        id: String(level.id),
        add: { available: Number(row.quantity) },
      });
      operations.push({
        op: 'update',
        table: 'reservations',
        id: String(row.id),
        patch: { state: 'released' },
        expected_version: row.version,
      });
    }
    if (operations.length > 0) {
      await ctx.sdk.data.batch({ operations: operations as never });
    }
    return {
      state: 'released',
      attempt_id: attemptId,
      lines: rows.map((row) => ({
        variant_id: String(row.variant_id),
        location_id: String(row.location_id),
        quantity: Number(row.quantity),
      })),
    };
  },

  async commit(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const attemptId = textOf(body.attempt_id, 'attempt_id');
    const rows = (await reservationsFor(ctx, attemptId)).filter((row) => row.state === 'held');
    if (rows.length > 0) {
      await ctx.sdk.data.batch({
        operations: rows.map((row) => ({
          op: 'update' as const,
          table: 'reservations',
          id: String(row.id),
          patch: { state: 'committed' },
          expected_version: row.version,
        })),
      });
    }
    return {
      state: 'committed',
      attempt_id: attemptId,
      lines: rows.map((row) => ({
        variant_id: String(row.variant_id),
        location_id: String(row.location_id),
        quantity: Number(row.quantity),
      })),
    };
  },
};
