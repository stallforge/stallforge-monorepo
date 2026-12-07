import type { PluginContext } from '#sdk';

export const SIGNING_SECRET = 'signing_key';
export const MAX_LINK_SECONDS = 86_400;

export const payloadOf = (assetId: string, expires: number): string => `${assetId}:${expires}`;

export async function signLink(ctx: PluginContext, assetId: string, expires: number): Promise<string> {
  return ctx.sdk.crypto.hmac({ secret: SIGNING_SECRET, data_text: payloadOf(assetId, expires), encoding: 'hex' });
}

export async function linkIsValid(
  ctx: PluginContext,
  assetId: string,
  expires: unknown,
  signature: unknown,
  nowSeconds: number,
): Promise<boolean> {
  if (typeof expires !== 'string' || !/^[0-9]{1,12}$/.test(expires)) return false;
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Number(expires) <= nowSeconds) return false;
  try {
    const expected = await signLink(ctx, assetId, Number(expires));
    return await ctx.sdk.crypto.compare({ a: expected, b: signature });
  } catch (error) {
    if ((error as { code?: string })?.code === 'secret_not_set') return false;
    throw error;
  }
}
