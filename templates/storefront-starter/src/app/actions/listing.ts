'use server';

import type { Product } from '#storefront-client';
import { copy } from '../../copy/shop.ts';
import { imageUrl } from '../../lib/images.ts';
import { type ListingForm, parseListing } from '../../lib/listing.ts';
import { formatMinor } from '../../lib/money.ts';
import { store } from '../../lib/store.ts';

type LoadMoreInput = { params: ListingForm; cursor: string; currency: string };

export async function loadMore(input: LoadMoreInput) {
  const { env, client } = store();
  const query: Record<string, string> = { cursor: input.cursor };
  for (const [key, value] of Object.entries(input.params)) {
    if (value !== undefined) query[key] = value === true ? 'true' : String(value);
  }
  const parsed = parseListing(query, { currency: env.currency });
  const page = await client.listProducts(parsed.input).catch(() => null);
  if (page === null || !page.ok) return { ok: false as const };
  return {
    ok: true as const,
    nextCursor: page.body.next_cursor,
    cards: page.body.items.map((item: Product) => {
      const first = item.images?.[0];
      const src = first === undefined ? null : imageUrl(env.apiUrl, first);
      return {
        id: item.id,
        handle: item.handle,
        title: item.title,
        image: src,
        priceText: item.price === null ? null : formatMinor(item.price.min, item.price.currency),
        available: item.available,
        from: item.price !== null && item.price.min !== item.price.max ? copy.from : null,
      };
    }),
  };
}
