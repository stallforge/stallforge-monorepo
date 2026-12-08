import { Filters } from '../../components/filters.tsx';
import { ProductGrid } from '../../components/product-grid.tsx';
import { copy } from '../../copy/shop.ts';
import { parseListing } from '../../lib/listing.ts';
import { store } from '../../lib/store.ts';

export const dynamic = 'force-dynamic';

export default async function ShopPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { env, client } = store();
  const parsed = parseListing(await searchParams, { currency: env.currency });
  const [products, categories, collections] = await Promise.all([
    client.listProducts(parsed.input).catch(() => null),
    client.listCategories({}).catch(() => null),
    client.listCollections({}).catch(() => null),
  ]);
  return (
    <>
      <h1>{copy.shopHeading}</h1>
      {parsed.dropped.length > 0 ? <p role="status">{copy.droppedFilter}</p> : null}
      <ul aria-label={copy.activeFilters} className="chips">
        {parsed.chips.map((chip) => (
          <li key={chip.label}>
            <a href={chip.removeHref}>
              {chip.label}
              <span className="visually-hidden">, {copy.remove}</span>
            </a>
          </li>
        ))}
      </ul>
      <Filters
        form={parsed.form}
        currency={env.currency}
        categories={categories?.ok ? categories.body.items : null}
        collections={collections?.ok ? collections.body.items : null}
      />
      {products?.ok ? (
        <ProductGrid
          items={products.body.items}
          nextCursor={products.body.next_cursor}
          currency={env.currency}
          empty={copy.noMatches}
          loadMoreParams={{ ...parsed.form }}
        />
      ) : (
        <p role="alert">{copy.listError}</p>
      )}
    </>
  );
}
