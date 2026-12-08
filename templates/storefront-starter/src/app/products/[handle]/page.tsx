import { notFound, permanentRedirect } from 'next/navigation';
import type { Product } from '#storefront-client';
import { AddToCart } from '../../../components/add-to-cart.tsx';
import { Description } from '../../../components/description.tsx';
import { copy } from '../../../copy/shop.ts';
import { imageUrl } from '../../../lib/images.ts';
import { formatMinor } from '../../../lib/money.ts';
import { store } from '../../../lib/store.ts';
import { optionStates, pickVariant } from '../../../lib/variants.ts';

export const dynamic = 'force-dynamic';

export default async function ProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { handle } = await params;
  const query = await searchParams;
  const { env, client } = store();
  const result = await client.getProductByHandle({ handle, currency: env.currency }).catch(() => null);
  if (result === null) return <p role="alert">{copy.productError}</p>;
  if (result.ok && result.status === 301) {
    const target = result.body.redirect.handle;
    const keep = new URLSearchParams(
      Object.entries(query).flatMap(([key, value]) => (typeof value === 'string' ? [[key, value]] : [])),
    );
    permanentRedirect(`/products/${encodeURIComponent(target)}${keep.size > 0 ? `?${keep}` : ''}`);
  }
  if (!result.ok) {
    if (result.status === 404) notFound();
    return <p role="alert">{copy.productError}</p>;
  }
  if (result.status !== 200) return <p role="alert">{copy.productError}</p>;
  const product: Product = result.body;
  const selected: Record<string, string> = {};
  for (const option of product.options) {
    const value = query[`option_${option.name}`];
    if (typeof value === 'string' && option.values.includes(value)) {
      selected[option.name] = value;
    }
  }
  const byId =
    typeof query.variant === 'string' ? product.variants.find((variant) => variant.id === query.variant) : undefined;
  const picked = byId ?? pickVariant(product, selected);
  const complete = product.options.every((option) => selected[option.name] !== undefined) || byId !== undefined;
  const states = optionStates(product, selected);
  const priceKnown = product.price !== null && typeof product.available === 'boolean';
  const price = picked?.price ?? product.price?.min ?? null;
  const soldOut = product.available === false;
  const images = product.images ?? [];

  // When every option is chosen and a variant matches, expose it as ?variant= for shareable URLs.
  if (
    byId === undefined &&
    picked !== null &&
    product.options.every((option) => selected[option.name] !== undefined) &&
    typeof query.variant !== 'string'
  ) {
    const keep = new URLSearchParams(Object.entries(selected).map(([name, value]) => [`option_${name}`, value]));
    keep.set('variant', picked.id);
    // Keep rendering; do not auto-redirect on every paint. The Show price button drives the GET.
  }

  return (
    <article className="product">
      <div className="product-images">
        {images.map((id, index) => {
          const src = imageUrl(env.apiUrl, id);
          return src ? (
            <img
              key={id}
              src={src}
              alt={`${product.title} (${index + 1} of ${images.length})`}
              loading={index === 0 ? 'eager' : 'lazy'}
              fetchPriority={index === 0 ? 'high' : undefined}
            />
          ) : null;
        })}
      </div>
      <div className="product-info">
        <h1>{product.title}</h1>
        {priceKnown && price ? (
          <p className="price">{formatMinor(price, env.currency)}</p>
        ) : (
          <p role="alert">{copy.priceError}</p>
        )}
        <p>{soldOut ? copy.soldOut : copy.inStock}</p>
        <form method="get" action={`/products/${encodeURIComponent(product.handle)}`}>
          {product.options.map((option) => (
            <fieldset key={option.name}>
              <legend>{option.name}</legend>
              {option.values.map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={`option_${option.name}`}
                    value={value}
                    defaultChecked={selected[option.name] === value}
                  />
                  {value}
                  {states[option.name][value].available ? null : <span> ({copy.noSuchVariantShort})</span>}
                </label>
              ))}
            </fieldset>
          ))}
          {picked !== null ? <input type="hidden" name="variant" value={picked.id} /> : null}
          <button type="submit" className="button-secondary">
            {copy.showPrice}
          </button>
        </form>
        {complete && picked === null ? <p role="status">{copy.noSuchVariant}</p> : null}
        <AddToCart
          variantId={picked?.id ?? ''}
          soldOut={soldOut}
          unavailableReason={priceKnown ? null : copy.priceError}
        />
        {product.description ? <Description text={product.description} /> : null}
      </div>
    </article>
  );
}
