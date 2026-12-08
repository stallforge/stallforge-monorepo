import { notFound, permanentRedirect } from 'next/navigation';
import { ProductGrid } from '../../../components/product-grid.tsx';
import { copy } from '../../../copy/shop.ts';
import { parseListing } from '../../../lib/listing.ts';
import { store } from '../../../lib/store.ts';

export const dynamic = 'force-dynamic';

export default async function CollectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { handle } = await params;
  const query = await searchParams;
  const { env, client } = store();
  const found = await client.getCollectionByHandle({ handle }).catch(() => null);
  if (found === null) return <p role="alert">{copy.listError}</p>;
  if (found.ok && found.status === 301) {
    permanentRedirect(`/collections/${encodeURIComponent(found.body.redirect.handle)}`);
  }
  if (!found.ok) {
    if (found.status === 404) notFound();
    return <p role="alert">{copy.listError}</p>;
  }
  const collection = found.body;
  const basePath = `/collections/${encodeURIComponent(collection.handle)}`;
  const parsed = parseListing({ ...query, collection: collection.id }, { currency: env.currency, basePath });
  const products = await client.listProducts(parsed.input).catch(() => null);
  return (
    <>
      <h1>{collection.name}</h1>
      {parsed.dropped.length > 0 ? <p role="status">{copy.droppedFilter}</p> : null}
      {products?.ok ? (
        <ProductGrid
          items={products.body.items}
          nextCursor={products.body.next_cursor}
          currency={env.currency}
          empty={copy.noMatches}
          loadMoreParams={{ ...parsed.form, collection: collection.id }}
          basePath={basePath}
        />
      ) : (
        <p role="alert">{copy.listError}</p>
      )}
    </>
  );
}
