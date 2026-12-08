import { type ListingForm, serializeListing } from '../lib/listing.ts';
import { type CardItem, ProductCard } from './product-card.tsx';
import { ShowMore } from './show-more.tsx';

export function ProductGrid({
  items,
  nextCursor,
  currency,
  empty,
  loadMoreParams,
  basePath = '/shop',
}: {
  items: CardItem[];
  nextCursor: string | null;
  currency: string;
  empty: string;
  loadMoreParams: ListingForm;
  basePath?: string;
}) {
  if (items.length === 0) return <p>{empty}</p>;
  return (
    <>
      <ul className="grid" id="product-grid">
        {items.map((item, index) => (
          <li key={item.id}>
            <ProductCard item={item} priority={index < 4} />
          </li>
        ))}
      </ul>
      {nextCursor ? (
        <ShowMore
          href={`${basePath}${serializeListing(loadMoreParams, { cursor: nextCursor })}`}
          cursor={nextCursor}
          params={loadMoreParams}
          currency={currency}
        />
      ) : null}
    </>
  );
}
