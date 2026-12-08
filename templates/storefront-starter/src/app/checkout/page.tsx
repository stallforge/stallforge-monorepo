import { cookies, headers } from 'next/headers';
import { CheckoutForm } from '../../components/checkout/checkout-form.tsx';
import { copy } from '../../copy/checkout.ts';
import { loadCart } from '../../lib/cart.ts';
import { orderingAllowed, readPolicy } from '../../lib/consent.ts';
import { loadPaymentOrigins } from '../../lib/payment-origins.ts';
import { store } from '../../lib/store.ts';
import '../../styles/checkout.css';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { env, client } = store();
  const jar = await cookies();
  const cart = await loadCart({
    client,
    cookies: jar,
    siteUrl: env.siteUrl,
    currency: env.currency,
  });
  if (cart === null || cart.lines.length === 0) {
    return (
      <>
        <h1>{copy.emptyHeading}</h1>
        <p>{copy.emptyBody}</p>
        <a href="/shop">{copy.shopLink}</a>
      </>
    );
  }

  const [policyAnswer, origins] = await Promise.all([
    client.getCheckoutPolicy({}).catch(() => null),
    loadPaymentOrigins(client),
  ]);
  const policy = policyAnswer?.ok ? readPolicy(policyAnswer.body) : null;
  if (policy === null) return <p role="alert">{copy.policyLoadError}</p>;
  const gate = orderingAllowed({ policy, nodeEnv: process.env.NODE_ENV });
  if (!gate.allowed) {
    return (
      <>
        <h1>{copy.pausedHeading}</h1>
        <p>{copy.pausedBody}</p>
        <p>{copy.pausedOperator}</p>
      </>
    );
  }

  const pairId = jar.get('cart_id')?.value ?? '';
  const pairToken = jar.get('cart_token')?.value ?? '';
  const shipping =
    cart.shipping_address !== null
      ? await client
          .listShippingOptions({ id: pairId, cartToken: pairToken, 'X-Cart-Token': pairToken })
          .catch(() => null)
      : null;
  const nonce = (await headers()).get('x-nonce') ?? '';
  const query = await searchParams;
  const error = typeof query.error === 'string' ? query.error : undefined;

  type ShippingBody = {
    options: Array<{ rate_id: string; amount: string; currency: string; label: string | null }>;
  };
  const options =
    shipping?.ok && shipping.body && typeof shipping.body === 'object' && 'options' in shipping.body
      ? (shipping.body as ShippingBody).options
      : null;

  return (
    <CheckoutForm
      cart={cart}
      policy={policy}
      originsOk={origins.ok}
      scriptOrigins={origins.ok ? origins.origins.script_src : []}
      frameOrigins={origins.ok ? origins.origins.frame_src : []}
      provider={env.paymentProvider}
      shippingOptions={options}
      shippingFailed={shipping !== null && !shipping.ok}
      nonce={nonce}
      attemptKey={crypto.randomUUID()}
      declined={error === 'payment'}
    />
  );
}
