import { ProductGrid } from '../../components/product-grid.tsx';
import { copy } from '../../copy/shop.ts';
import { parseListing } from '../../lib/listing.ts';
import { store } from '../../lib/store.ts';

export const dynamic = 'force-dynamic';

function SearchForm({ q }: { q: string }) {
  return (
    <form method="get" action="/search" className="search-page-form">
      <label htmlFor="search-q">{copy.searchLabel}</label>
      <input id="search-q" name="q" type="search" defaultValue={q} autoComplete="off" />
      <button type="submit" className="button">
        {copy.searchSubmit}
      </button>
    </form>
  );
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const { env, client } = store();
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (q === '') {
    return (
      <>
        <h1>{copy.searchHeading}</h1>
        <SearchForm q="" />
        <p>{copy.emptyQuery}</p>
      </>
    );
  }
  const { input } = parseListing(
    { cursor: typeof query.cursor === 'string' ? query.cursor : undefined },
    { currency: env.currency },
  );
  const result = await client
    .searchProducts({ q, limit: input.limit, cursor: input.cursor, currency: env.currency })
    .catch(() => null);
  if (result !== null && !result.ok && result.status === 429) {
    return (
      <>
        <h1>{copy.searchHeading}</h1>
        <SearchForm q={q} />
        <p role="alert">{copy.searchRateLimited}</p>
      </>
    );
  }
  if (result !== null && !result.ok && result.status === 400) {
    return (
      <>
        <h1>{copy.searchHeading}</h1>
        <SearchForm q={q} />
        <p role="status">{copy.emptyQuery}</p>
      </>
    );
  }
  if (result === null || !result.ok) {
    return (
      <>
        <h1>{copy.searchHeading}</h1>
        <SearchForm q={q} />
        <p role="alert">{copy.listError}</p>
      </>
    );
  }
  return (
    <>
      <h1>
        {copy.searchHeading}: {q}
      </h1>
      <SearchForm q={q} />
      {result.body.truncated ? <p role="status">{copy.searchTruncated}</p> : null}
      <ProductGrid
        items={result.body.items}
        nextCursor={result.body.next_cursor}
        currency={env.currency}
        empty={copy.noMatches}
        loadMoreParams={{}}
        basePath={`/search?q=${encodeURIComponent(q)}`}
      />
    </>
  );
}
