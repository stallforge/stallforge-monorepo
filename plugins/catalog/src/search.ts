import type { Plain, PluginContext } from '#sdk';
import { currencyOf } from './prices.ts';
import { asRecord, fail, type Row } from './shared.ts';
import { storeProductView } from './store.ts';
import { unitSystemOf } from './units.ts';

const MIN_QUERY = 2;
const MAX_QUERY = 100;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const DEFAULT_SCAN = 5000;
const HARD_SCAN = 50000;
const IN_LIMIT = 50;

type Hit = { id: string; rank: number; title: string; row: Row | null };

export function rankOf(needle: string, value: string): number | null {
  const text = value.toLowerCase();
  if (text === needle) return 0;
  if (text.startsWith(needle)) return 1;
  if (text.includes(needle)) return 2;
  return null;
}

const best = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

function key(hit: Hit): [number, string, string] {
  return [hit.rank, hit.title.toLowerCase(), hit.id];
}

function after(a: [number, string, string], cursor: [number, string, string]): boolean {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] < cursor[i]) return false;
    if (a[i] > cursor[i]) return true;
  }
  return false;
}

function decode(raw: string): [number, string, string] {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      typeof parsed[0] === 'number' &&
      typeof parsed[1] === 'string' &&
      typeof parsed[2] === 'string'
    ) {
      return [parsed[0], parsed[1], parsed[2]];
    }
  } catch {
    // falls through to the error below
  }
  throw fail('bad_cursor', 'the cursor is not valid');
}

async function scanLimit(ctx: PluginContext): Promise<number> {
  const raw = await ctx.sdk.settings.get('search_scan_limit');
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 ? Math.min(raw, HARD_SCAN) : DEFAULT_SCAN;
}

async function scanProducts(ctx: PluginContext, needle: string, cap: number, hits: Map<string, Hit>): Promise<boolean> {
  let truncated = false;
  let seen = 0;
  let next: string | undefined;
  do {
    const page = await ctx.sdk.data.list({
      table: 'products',
      where: { status: 'published' },
      order_by: { column: 'title' },
      limit: 200,
      ...(next ? { cursor: next } : {}),
    });
    for (const row of page.items as Row[]) {
      if (seen >= cap) {
        truncated = true;
        break;
      }
      seen += 1;
      const rank = best(rankOf(needle, String(row.handle ?? '')), rankOf(needle, String(row.title ?? '')));
      if (rank !== null) hits.set(String(row.id), { id: String(row.id), rank, title: String(row.title ?? ''), row });
    }
    if (truncated) break;
    next = page.next_cursor ?? undefined;
  } while (next !== undefined);
  return truncated;
}

async function scanVariants(
  ctx: PluginContext,
  needle: string,
  cap: number,
): Promise<{
  skuRank: Map<string, number>;
  truncated: boolean;
}> {
  const skuRank = new Map<string, number>();
  let truncated = false;
  let seen = 0;
  let next: string | undefined;
  do {
    const page = await ctx.sdk.data.list({
      table: 'variants',
      order_by: { column: 'sku' },
      limit: 200,
      ...(next ? { cursor: next } : {}),
    });
    for (const row of page.items as Row[]) {
      if (seen >= cap) {
        truncated = true;
        break;
      }
      seen += 1;
      const rank = rankOf(needle, String(row.sku ?? ''));
      if (rank !== null) {
        const productId = String(row.product_id);
        skuRank.set(productId, Math.min(skuRank.get(productId) ?? rank, rank));
      }
    }
    if (truncated) break;
    next = page.next_cursor ?? undefined;
  } while (next !== undefined);
  return { skuRank, truncated };
}

export async function searchStoreProducts(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request?.query) ?? {};
  const currency = currencyOf(query);
  const needle = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';
  if (needle.length < MIN_QUERY || needle.length > MAX_QUERY) {
    throw fail('bad_input', `q must be ${MIN_QUERY} to ${MAX_QUERY} characters`, { reason: 'query_too_short' });
  }
  const limitRaw = typeof query.limit === 'string' ? Number(query.limit) : DEFAULT_LIMIT;
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, MAX_LIMIT) : DEFAULT_LIMIT;
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? decode(query.cursor) : null;
  const cap = await scanLimit(ctx);

  const hits = new Map<string, Hit>();
  let truncated = await scanProducts(ctx, needle, cap, hits);
  const variantScan = await scanVariants(ctx, needle, cap);
  truncated = truncated || variantScan.truncated;
  const { skuRank } = variantScan;

  const missing = [...skuRank.keys()].filter((id) => !hits.has(id));
  for (let at = 0; at < missing.length; at += IN_LIMIT) {
    const chunk = missing.slice(at, at + IN_LIMIT);
    const page = await ctx.sdk.data.list({ table: 'products', where: { id: { in: chunk } }, limit: 200 });
    for (const row of page.items as Row[]) {
      if (String(row.status) !== 'published') continue;
      hits.set(String(row.id), {
        id: String(row.id),
        rank: skuRank.get(String(row.id)) ?? 2,
        title: String(row.title ?? ''),
        row,
      });
    }
  }
  for (const [id, rank] of skuRank) {
    const hit = hits.get(id);
    if (hit !== undefined && rank < hit.rank) hit.rank = rank;
  }

  const ordered = [...hits.values()].sort((a, b) => {
    const [ar, at, ai] = key(a);
    const [br, bt, bi] = key(b);
    return ar - br || (at < bt ? -1 : at > bt ? 1 : 0) || (ai < bi ? -1 : ai > bi ? 1 : 0);
  });
  const windowed = cursor === null ? ordered : ordered.filter((hit) => after(key(hit), cursor));
  const slice = windowed.slice(0, limit);
  const system = unitSystemOf(await ctx.sdk.settings.get('unit_system'));
  const items: Plain[] = [];
  for (const hit of slice) {
    items.push(await storeProductView(ctx, hit.row as Row, system, { currency, withVariantPrices: false }));
  }
  const last = slice[slice.length - 1];
  const more = windowed.length > slice.length && last !== undefined;
  return {
    status: 200,
    body: {
      items,
      next_cursor: more ? Buffer.from(JSON.stringify(key(last))).toString('base64url') : null,
      truncated,
    },
  };
}
