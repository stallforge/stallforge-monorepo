import { COPY } from '../copy/common.ts';
import { copy } from '../copy/shop.ts';
import { imageUrl } from '../lib/images.ts';
import { formatMinor } from '../lib/money.ts';
import { store } from '../lib/store.ts';

export type CardItem = {
  id: string;
  handle: string;
  title: string;
  images: string[] | null;
  available: boolean;
  price: { currency: string; min: string; max: string } | null;
};

/** Listing and home share one card. Home can pass apiUrl; listing reads it from the store env. */
export function ProductCard({
  product,
  item,
  apiUrl,
  priority = false,
}: {
  product?: CardItem;
  item?: CardItem;
  apiUrl?: string;
  priority?: boolean;
}) {
  const card = item ?? product;
  if (card === undefined) throw new Error('ProductCard needs a product');
  const base = apiUrl ?? store().env.apiUrl;
  const first = card.images?.[0];
  const src = first === undefined ? null : imageUrl(base, first);
  const ranged = card.price !== null && card.price.min !== card.price.max;
  const price =
    card.price === null ? null : `${ranged ? `${copy.from} ` : ''}${formatMinor(card.price.min, card.price.currency)}`;
  return (
    <a className="card" href={`/products/${encodeURIComponent(card.handle)}`}>
      <span className="card-image">
        {src === null ? (
          <span className="card-ground">{card.title}</span>
        ) : (
          <img
            src={src}
            alt=""
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : undefined}
            sizes="(min-width: 64em) 25vw, (min-width: 40em) 50vw, 100vw"
          />
        )}
      </span>
      <span className="card-title">{card.title}</span>
      {!card.available && <span className="card-stock">{COPY.soldOut}</span>}
      {price !== null && <span className="card-price">{price}</span>}
    </a>
  );
}
