import type { StoreEnv } from './env.ts';
import { logOnce } from './log.ts';

export type Band<T> = { ok: true; items: T[] } | { ok: false };
export type Money = { currency: string; min: string; max: string } | null;
export type ProductCard = {
  id: string;
  title: string;
  handle: string;
  images: string[] | null;
  available: boolean;
  price: Money;
};
export type CollectionTile = { id: string; name: string; handle: string };

type Result<B> =
  | { ok: true; status: number; body: B; headers: Headers }
  | { ok: false; status: number; error: { code?: string; message?: string; request_id?: string }; headers: Headers };
export type HomeClient = {
  listProducts(input: { limit: number; sort: 'newest'; currency: string }): Promise<Result<{ items: ProductCard[] }>>;
  listCollections(input: Record<string, never>): Promise<Result<{ items: CollectionTile[] }>>;
};

async function band<T>(label: string, call: () => Promise<Result<{ items: T[] }>>): Promise<Band<T>> {
  try {
    const answer = await call();
    if (answer.ok) return { ok: true, items: answer.body.items };
    logOnce('home_band_failed', {
      band: label,
      status: answer.status,
      request_id: answer.error.request_id ?? null,
    });
  } catch (error) {
    logOnce('home_band_failed', {
      band: label,
      status: 0,
      request_id: null,
      reason: error instanceof Error ? error.name : 'error',
    });
  }
  return { ok: false };
}

export async function loadHome(
  client: HomeClient,
  env: StoreEnv,
): Promise<{ products: Band<ProductCard>; collections: Band<CollectionTile> }> {
  const [products, collections] = await Promise.all([
    band('products', () => client.listProducts({ limit: 8, sort: 'newest', currency: env.currency })),
    band('collections', () => client.listCollections({})),
  ]);
  return { products, collections };
}
