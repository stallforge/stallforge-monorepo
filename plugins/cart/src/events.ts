import type { Plain, PluginContext } from '#sdk';

export type CartChange = 'created' | 'lines' | 'contact' | 'addresses' | 'shipping' | 'adjustments' | 'merged';

type CartLike = { id: string; email?: Plain; customer_id?: Plain };

/** One cart.updated per successful write. The payload holds ids and a flag only, because the outbox keeps it. */
export async function announceCart(ctx: PluginContext, cart: CartLike, change: CartChange): Promise<void> {
  const customerId = typeof cart.customer_id === 'string' && cart.customer_id !== '' ? cart.customer_id : null;
  await ctx.sdk.events.emit('cart.updated', {
    cart_id: String(cart.id),
    change,
    has_email: typeof cart.email === 'string' && cart.email !== '',
    ...(customerId === null ? {} : { customer_id: customerId }),
  });
}
