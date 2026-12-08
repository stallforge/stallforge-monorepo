import { COPY } from '../copy/common.ts';
import type { ProductCard as Card } from '../lib/home.ts';
import { imageUrl } from '../lib/image.ts';
import { formatMinor } from '../lib/money.ts';

export function ProductCard({ product, apiUrl }: { product: Card; apiUrl: string }) {
  const first = product.images?.[0];
  const price =
    product.price === null
      ? null
      : product.price.min === product.price.max
        ? formatMinor(product.price.min, product.price.currency)
        : `${COPY.from} ${formatMinor(product.price.min, product.price.currency)}`;
  return (
    <a className="card" href={`/products/${encodeURIComponent(product.handle)}`}>
      {first === undefined ? (
        <span className="card-ground">{product.title}</span>
      ) : (
        <img src={imageUrl(apiUrl, first)} alt="" width={640} height={800} loading="lazy" />
      )}
      <span className="card-title">{product.title}</span>
      {!product.available && <span>{COPY.soldOut}</span>}
      {price !== null && <span className="card-price">{price}</span>}
    </a>
  );
}
