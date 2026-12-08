import { ProductCard } from '../components/product-card.tsx';
import { COPY } from '../copy/common.ts';
import { loadHome } from '../lib/home.ts';
import { imageUrl } from '../lib/image.ts';
import { store } from '../lib/store.ts';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const { env, client } = store();
  const home = await loadHome(client, env);
  const noProducts = home.products.ok && home.products.items.length === 0;
  const firstCollection = home.collections.ok ? home.collections.items[0] : undefined;
  const heroImage = home.products.ok
    ? home.products.items.find((product) => product.images?.[0] !== undefined)?.images?.[0]
    : undefined;

  return (
    <>
      <section className="hero" aria-labelledby="home-hero">
        <div>
          <h1 id="home-hero">{firstCollection?.name ?? env.name}</h1>
          {env.tagline !== '' && <p>{env.tagline}</p>}
          {firstCollection !== undefined && (
            <a className="button" href={`/collections/${encodeURIComponent(firstCollection.handle)}`}>
              {COPY.shopCollection}
            </a>
          )}
        </div>
        {heroImage === undefined || imageUrl(env.apiUrl, heroImage) === null ? (
          <div className="hero-ground">{firstCollection?.name ?? env.name}</div>
        ) : (
          <img
            src={imageUrl(env.apiUrl, heroImage) ?? undefined}
            alt=""
            width={960}
            height={720}
            fetchPriority="high"
          />
        )}
      </section>

      <section aria-labelledby="new-arrivals">
        <div className="section-head">
          <h2 id="new-arrivals">{COPY.newArrivals}</h2>
          <a href="/products">{COPY.viewAll}</a>
        </div>
        {!home.products.ok ? (
          <p className="status-line" role="status">
            {COPY.bandError} <a href="/">{COPY.tryAgain}</a>
          </p>
        ) : noProducts ? (
          <>
            <h3>{COPY.emptyHeading}</h3>
            <p>{COPY.emptyBody}</p>
            <a href="/contact">{COPY.emptyLink}</a>
          </>
        ) : (
          <ul className="grid">
            {home.products.items.map((product) => (
              <li key={product.id}>
                <ProductCard product={product} apiUrl={env.apiUrl} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {!home.collections.ok ? (
        <section aria-labelledby="by-collection">
          <div className="section-head">
            <h2 id="by-collection">{COPY.shopByCollection}</h2>
          </div>
          <p className="status-line" role="status">
            {COPY.bandError} <a href="/">{COPY.tryAgain}</a>
          </p>
        </section>
      ) : home.collections.items.length > 0 ? (
        <section aria-labelledby="by-collection">
          <div className="section-head">
            <h2 id="by-collection">{COPY.shopByCollection}</h2>
          </div>
          <ul className="collection-list">
            {home.collections.items.map((tile) => (
              <li key={tile.id}>
                <a href={`/collections/${encodeURIComponent(tile.handle)}`}>{tile.name}</a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
