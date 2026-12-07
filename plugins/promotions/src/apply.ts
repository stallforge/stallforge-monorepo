import type { Plain, PluginContext } from '#sdk';
import { windowState } from './window.ts';

export type Row = { id: string; version: number } & Record<string, Plain>;
type BatchOperation = Parameters<PluginContext['sdk']['data']['batch']>[0]['operations'][number];

type CartSummary = {
  subtotal: string;
  currency: string;
  customer_id: string | null;
  lines: Array<{ variant_id: string; product_id: string; quantity: number; gross: string }>;
};

type Claim = { previous: Row | null; previousCode: Row | null; claimId: string } | { already: true };

const CLAIM_RETRIES = 3;

export const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

const codeOf = (error: unknown) => (error as { code?: string })?.code;

export function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

export function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} must not include ${key}`, { field: key });
  }
}

export function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} is required`);
  return value.trim();
}

export function normalizeCode(value: unknown): string {
  if (typeof value !== 'string') throw fail('bad_input', 'code must be a string');
  const text = value.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,50}$/.test(text)) {
    throw fail('bad_input', 'code must be 1 to 50 letters, digits, dashes or underscores');
  }
  return text;
}

async function findCode(ctx: PluginContext, text: string): Promise<Row> {
  const found = (await ctx.sdk.data.list({ table: 'codes', where: { code: text }, limit: 1 })).items[0] as
    | Row
    | undefined;
  if (found === undefined || found.active !== true) throw fail('not_found', 'the code is not valid');
  return found;
}

async function getRow(ctx: PluginContext, table: string, id: string): Promise<Row | null> {
  try {
    return (await ctx.sdk.data.get({ table, id })) as Row;
  } catch (error) {
    if (codeOf(error) === 'not_found') return null;
    throw error;
  }
}

async function claimOf(ctx: PluginContext, cartId: string): Promise<Row | null> {
  const found = await ctx.sdk.data.list({ table: 'code_uses', where: { cart_id: cartId }, limit: 1 });
  return (found.items[0] as Row | undefined) ?? null;
}

const limited = (code: Row | null) => code !== null && typeof code.usage_limit === 'number';

/** Product ids the rule is limited to, or null when the code applies to the whole cart. */
async function eligibleProducts(ctx: PluginContext, code: Row, cart: CartSummary): Promise<string[] | null> {
  const targets = (await ctx.sdk.data.list({ table: 'code_targets', where: { code_id: code.id }, limit: 200 }))
    .items as Row[];
  if (targets.length === 0) return null;
  const cartProducts = [...new Set(cart.lines.map((line) => line.product_id).filter((id) => id !== ''))];
  const matched = new Set<string>();
  const direct = new Set(targets.filter((t) => t.kind === 'product').map((t) => String(t.target_id)));
  for (const productId of cartProducts) if (direct.has(productId)) matched.add(productId);
  const categoryIds = targets.filter((t) => t.kind === 'category').map((t) => String(t.target_id));
  const collectionIds = targets.filter((t) => t.kind === 'collection').map((t) => String(t.target_id));
  if (cartProducts.length > 0 && (categoryIds.length > 0 || collectionIds.length > 0)) {
    const answer = (await ctx.sdk.plugins.call({
      plugin: 'catalog',
      service: 'match_products',
      input: { product_ids: cartProducts, category_ids: categoryIds, collection_ids: collectionIds },
    })) as { product_ids?: string[] };
    for (const productId of answer.product_ids ?? []) matched.add(productId);
  }
  if (matched.size === 0) throw fail('bad_input', 'no item in the cart qualifies', { reason: 'no_eligible_items' });
  return [...matched];
}

function ruleFor(code: Row, productIds: string[] | null): Record<string, Plain> {
  const extra: Record<string, Plain> = {};
  if (typeof code.min_subtotal === 'string') extra.min_subtotal = code.min_subtotal;
  if (typeof code.ends_at === 'string') extra.valid_until = code.ends_at;
  if (code.type === 'free_shipping') return { type: 'free_shipping', ...extra };
  const rule: Record<string, Plain> =
    code.type === 'percentage'
      ? { type: 'percentage', bps: Number(code.value) }
      : { type: 'fixed', amount: String(code.value) };
  if (productIds !== null) rule.product_ids = productIds;
  return { ...rule, ...extra };
}

async function setPromotion(ctx: PluginContext, cartId: string, code: Row, rule: Record<string, Plain>) {
  await ctx.sdk.plugins.call({
    plugin: 'cart',
    service: 'set_adjustments',
    input: {
      cart_id: cartId,
      source: 'promotion',
      adjustments: [{ kind: 'discount', label: String(code.label ?? code.code), code: String(code.code), rule }],
    },
  });
}

async function customerSlot(ctx: PluginContext, code: Row, customerId: string | null): Promise<number | null> {
  if (typeof code.max_per_customer !== 'number') return null;
  if (customerId === null) {
    throw fail('bad_input', 'this code needs a signed-in customer', { reason: 'sign_in_required' });
  }
  const max = code.max_per_customer;
  const uses = (
    await ctx.sdk.data.list({ table: 'code_uses', where: { code_id: code.id, customer_id: customerId }, limit: max })
  ).items as Row[];
  if (uses.length >= max) {
    throw fail('conflict', 'the customer has used this code the most times allowed', {
      reason: 'per_customer_limit_exceeded',
    });
  }
  const taken = new Set(uses.map((use) => Number(use.slot)));
  for (let slot = 1; slot <= max; slot += 1) if (!taken.has(slot)) return slot;
  throw fail('conflict', 'the customer has used this code the most times allowed', {
    reason: 'per_customer_limit_exceeded',
  });
}

/** One all-or-nothing claim: release the cart's previous code, record this one, take one use. */
async function claimOnce(ctx: PluginContext, cartId: string, code: Row, cart: CartSummary): Promise<Claim> {
  const previous = await claimOf(ctx, cartId);
  if (previous !== null && previous.code_id === code.id) return { already: true };
  const slot = await customerSlot(ctx, code, cart.customer_id);

  const operations: BatchOperation[] = [];
  let previousCode: Row | null = null;
  if (previous !== null) {
    operations.push({ op: 'delete', table: 'code_uses', id: previous.id, expected_version: previous.version });
    previousCode = await getRow(ctx, 'codes', String(previous.code_id));
    if (previousCode !== null && limited(previousCode)) {
      operations.push({
        op: 'adjust',
        table: 'codes',
        id: previousCode.id,
        require: [{ field: 'uses_remaining', op: 'lt', value: Number(previousCode.usage_limit) }],
        add: { uses_remaining: 1 },
      });
    }
  }
  const insertIndex = operations.length;
  operations.push({
    op: 'insert',
    table: 'code_uses',
    row: {
      code_id: code.id,
      cart_id: cartId,
      customer_id: cart.customer_id,
      slot,
      applied_at: new Date().toISOString(),
    },
  });
  const takeIndex = limited(code) ? operations.length : -1;
  if (limited(code)) {
    operations.push({
      op: 'adjust',
      table: 'codes',
      id: code.id,
      require: [{ field: 'uses_remaining', op: 'gt', value: 0 }],
      add: { uses_remaining: -1 },
    });
  }

  try {
    const result = await ctx.sdk.data.batch({ operations });
    const inserted = asRecord((result as { results?: Plain[] }).results?.[insertIndex]);
    return { previous, previousCode, claimId: String(inserted?.id ?? '') };
  } catch (error) {
    const index = (error as { details?: { batch_index?: number } })?.details?.batch_index;
    if (codeOf(error) === 'precondition_failed' && index === takeIndex) {
      throw fail('conflict', 'the code is used up', { reason: 'code_exhausted' });
    }
    throw error;
  }
}

/** Undo a claim after the cart refused the adjustment. Best effort; a failure is audited. */
async function rollbackClaim(ctx: PluginContext, cartId: string, code: Row, claim: Exclude<Claim, { already: true }>) {
  const operations: BatchOperation[] = [{ op: 'delete', table: 'code_uses', id: claim.claimId }];
  if (limited(code)) {
    operations.push({
      op: 'adjust',
      table: 'codes',
      id: code.id,
      require: [{ field: 'uses_remaining', op: 'lt', value: Number(code.usage_limit) }],
      add: { uses_remaining: 1 },
    });
  }
  if (claim.previous !== null) {
    const { id: _id, version: _version, created_at: _created, updated_at: _updated, ...row } = claim.previous;
    operations.push({ op: 'insert', table: 'code_uses', row });
    if (claim.previousCode !== null && limited(claim.previousCode)) {
      operations.push({
        op: 'adjust',
        table: 'codes',
        id: claim.previousCode.id,
        require: [{ field: 'uses_remaining', op: 'gt', value: 0 }],
        add: { uses_remaining: -1 },
      });
    }
  }
  try {
    await ctx.sdk.data.batch({ operations });
  } catch (error) {
    await ctx.sdk.audit.record({
      action: 'promotions.apply_rollback',
      target: cartId,
      details: { code: codeOf(error) ?? 'unknown' },
    });
  }
}

export async function applyCode(ctx: PluginContext, input: { cart_id: string; code: unknown }): Promise<Plain> {
  const cartId = input.cart_id;
  const text = normalizeCode(input.code);
  const code = await findCode(ctx, text);
  const state = windowState(new Date(), {
    starts_at: typeof code.starts_at === 'string' ? code.starts_at : null,
    ends_at: typeof code.ends_at === 'string' ? code.ends_at : null,
  });
  if (state !== 'open') throw fail('conflict', 'the code is not usable now', { reason: state });

  const cart = (await ctx.sdk.plugins.call({
    plugin: 'cart',
    service: 'subtotal',
    input: { cart_id: cartId },
  })) as CartSummary;
  if (typeof code.currency === 'string' && code.currency !== cart.currency) {
    throw fail('bad_input', 'the code is for another currency', { reason: 'currency_mismatch' });
  }
  if (typeof code.min_subtotal === 'string' && BigInt(cart.subtotal) < BigInt(code.min_subtotal)) {
    throw fail('bad_input', 'the cart is below the minimum subtotal', { reason: 'min_subtotal_not_met' });
  }
  const productIds = code.type === 'free_shipping' ? null : await eligibleProducts(ctx, code, cart);
  const rule = ruleFor(code, productIds);

  let claim: Claim | null = null;
  for (let attempt = 0; attempt <= CLAIM_RETRIES && claim === null; attempt += 1) {
    try {
      claim = await claimOnce(ctx, cartId, code, cart);
    } catch (error) {
      if (codeOf(error) !== 'conflict' && codeOf(error) !== 'version_conflict') throw error;
      const reason = (error as { details?: { reason?: string } }).details?.reason;
      if (reason === 'code_exhausted' || reason === 'per_customer_limit_exceeded') throw error;
      const now = await claimOf(ctx, cartId);
      if (now !== null && now.code_id === code.id) claim = { already: true };
    }
  }
  if (claim === null) throw fail('conflict', 'the code could not be applied, try again', { reason: 'try_again' });

  try {
    await setPromotion(ctx, cartId, code, rule);
  } catch (error) {
    if (!('already' in claim)) await rollbackClaim(ctx, cartId, code, claim);
    throw error;
  }
  return { code: String(code.code), type: String(code.type), label: String(code.label ?? code.code) };
}

export async function removeCode(ctx: PluginContext, input: { cart_id: string }): Promise<Plain> {
  const claim = await claimOf(ctx, input.cart_id);
  if (claim === null) return { removed: false };
  await ctx.sdk.plugins.call({
    plugin: 'cart',
    service: 'set_adjustments',
    input: { cart_id: input.cart_id, source: 'promotion', adjustments: [] },
  });
  const code = await getRow(ctx, 'codes', String(claim.code_id));
  const release: BatchOperation = { op: 'delete', table: 'code_uses', id: claim.id, expected_version: claim.version };
  if (code !== null && limited(code)) {
    try {
      await ctx.sdk.data.batch({
        operations: [
          release,
          {
            op: 'adjust',
            table: 'codes',
            id: code.id,
            require: [{ field: 'uses_remaining', op: 'lt', value: Number(code.usage_limit) }],
            add: { uses_remaining: 1 },
          },
        ],
      });
      return { removed: true };
    } catch (error) {
      if (codeOf(error) !== 'precondition_failed') throw error;
    }
  }
  await ctx.sdk.data.batch({ operations: [release] });
  return { removed: true };
}

function requestHeaders(request: Record<string, Plain>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(asRecord(request.headers) ?? {})) {
    if (typeof value === 'string') out[key.toLowerCase()] = value;
  }
  return out;
}

async function authorizedCart(request: Record<string, Plain>, ctx: PluginContext): Promise<string> {
  const cartId = textOf(asRecord(request?.params)?.id, 'id');
  await ctx.sdk.plugins.call({
    plugin: 'cart',
    service: 'authorize_cart',
    input: { cart_id: cartId, token: requestHeaders(request)['x-cart-token'] ?? '' },
  });
  return cartId;
}

export async function applyStoreCode(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['code'], 'body');
  const cartId = await authorizedCart(request, ctx);
  return { status: 200, body: await applyCode(ctx, { cart_id: cartId, code: body.code }) };
}

export async function removeStoreCode(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const cartId = await authorizedCart(request, ctx);
  return { status: 200, body: await removeCode(ctx, { cart_id: cartId }) };
}

export async function applyCodeService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input) ?? {};
  onlyKeys(body, ['cart_id', 'code'], 'input');
  return applyCode(ctx, { cart_id: textOf(body.cart_id, 'cart_id'), code: body.code });
}

export async function removeCodeService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input) ?? {};
  onlyKeys(body, ['cart_id'], 'input');
  return removeCode(ctx, { cart_id: textOf(body.cart_id, 'cart_id') });
}
