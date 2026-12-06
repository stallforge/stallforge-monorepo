import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('catalog listing filters and sorts on PostgreSQL with second-store isolation', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  assert.equal(commerce.h.kernel.store.kind, 'postgres');

  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const category = await (
    await commerce.call('POST', '/plugins/catalog/categories', {
      body: { name: 'Drinkware', handle: `drinkware-${randomBytes(2).toString('hex')}` },
    })
  ).json();
  const collection = await (
    await commerce.call('POST', '/plugins/catalog/collections', {
      body: { name: 'Summer', handle: `summer-${randomBytes(2).toString('hex')}` },
    })
  ).json();
  const tag = await (
    await commerce.call('POST', '/plugins/catalog/tags', {
      body: { name: 'Outdoor', handle: `outdoor-${randomBytes(2).toString('hex')}` },
    })
  ).json();

  /** @type {Array<{ id: string, title: string, amount: string, inCategory: boolean, tagged: boolean, available: boolean, color: string | null }>} */
  const products = [];
  for (let i = 0; i < 30; i += 1) {
    const inCategory = i < 18;
    const tagged = i % 3 === 0;
    const available = i % 2 === 0;
    const color = i % 5 === 0 ? 'Red' : i % 5 === 1 ? 'Blue' : null;
    const amount = String(800 + i * 25);
    const title = `Listing ${String(i).padStart(2, '0')}`;
    const created = await commerce.call('POST', '/plugins/catalog/products', {
      body: {
        title,
        handle: `listing-${String(i).padStart(2, '0')}-${randomBytes(2).toString('hex')}`,
        status: 'published',
        available,
        variants: [
          {
            sku: `LST-${i}-${randomBytes(2).toString('hex')}`,
            weight_grams: 100 + i,
            ...(color ? { options: { Color: color } } : {}),
          },
        ],
      },
    });
    assert.equal(created.status, 201, await created.clone().text());
    const body = await created.json();
    const variantId = body.variants[0].id;

    if (inCategory || tagged || i < 5) {
      const linked = await commerce.call('PUT', `/plugins/catalog/products/${body.id}/links`, {
        body: {
          category_ids: inCategory ? [category.id] : [],
          collection_ids: i < 5 ? [collection.id] : [],
          tag_ids: tagged ? [tag.id] : [],
        },
      });
      assert.equal(linked.status, 200, await linked.clone().text());
    }

    if (color) {
      const options = await commerce.call('PUT', `/plugins/catalog/products/${body.id}/options`, {
        body: { values: [{ name: 'Color', value: color }] },
      });
      assert.equal(options.status, 200, await options.clone().text());
    }

    const priced = await commerce.call('PUT', '/plugins/pricing/prices', {
      body: { variant_id: variantId, currency: 'USD', amount },
    });
    assert.ok(priced.status === 200 || priced.status === 201, await priced.clone().text());

    // Pricing and inventory emitters arrive later; drive denormalized rows through the handlers.
    await commerce.h.kernel.loader.core.callHandler('catalog', 'onPriceChanged', {
      variant_id: variantId,
      currency: 'USD',
    });
    await commerce.h.kernel.loader.core.callHandler('catalog', 'onStockChanged', {
      variant_id: variantId,
      available,
    });

    products.push({
      id: body.id,
      title,
      amount,
      inCategory,
      tagged,
      available,
      color,
    });
  }

  /**
   * @param {Record<string, string>} query
   * @returns {Promise<string[]>}
   */
  async function listAll(query) {
    /** @type {string[]} */
    const ids = [];
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const params = new URLSearchParams({ limit: '20', ...query });
      if (cursor) params.set('cursor', cursor);
      const listed = await commerce.call('GET', `/plugins/catalog/products?${params.toString()}`);
      assert.equal(listed.status, 200, await listed.clone().text());
      const body = await listed.json();
      for (const item of body.items) ids.push(item.id);
      if (!body.next_cursor) break;
      cursor = body.next_cursor;
    }
    return ids;
  }

  const byCategory = await listAll({ category: category.id });
  assert.deepEqual(
    byCategory.sort(),
    products
      .filter((row) => row.inCategory)
      .map((row) => row.id)
      .sort(),
  );

  const byTagAvailable = await listAll({ tag: tag.id, available: 'true' });
  assert.deepEqual(
    byTagAvailable.sort(),
    products
      .filter((row) => row.tagged && row.available)
      .map((row) => row.id)
      .sort(),
  );

  const byOption = await listAll({ 'option[Color]': 'Red' });
  assert.deepEqual(
    byOption.sort(),
    products
      .filter((row) => row.color === 'Red')
      .map((row) => row.id)
      .sort(),
  );

  const byPrice = await listAll({ price_min: '900', price_max: '1000', currency: 'USD' });
  assert.deepEqual(
    byPrice.sort(),
    products
      .filter((row) => {
        const amount = Number(row.amount);
        return amount >= 900 && amount <= 1000;
      })
      .map((row) => row.id)
      .sort(),
  );

  const titleIds = await listAll({ sort: 'title' });
  const expectedTitle = [...products]
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1))
    .map((row) => row.id);
  assert.deepEqual(
    titleIds.filter((id) => products.some((row) => row.id === id)),
    expectedTitle,
  );

  const newestIds = await listAll({ sort: 'newest' });
  const expectedNewest = [...products].map((row) => row.id).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  assert.deepEqual(
    newestIds.filter((id) => products.some((row) => row.id === id)),
    expectedNewest,
  );

  const priceAscIds = await listAll({ sort: 'price_asc', currency: 'USD' });
  const expectedPriceAsc = [...products]
    .sort((a, b) => Number(a.amount) - Number(b.amount) || (a.id < b.id ? -1 : 1))
    .map((row) => row.id);
  assert.deepEqual(
    priceAscIds.filter((id) => products.some((row) => row.id === id)),
    expectedPriceAsc,
  );
  assert.ok(
    Number(products.find((row) => row.id === priceAscIds[0]).amount) <
      Number(products.find((row) => row.id === priceAscIds[priceAscIds.length - 1]).amount),
  );

  const otherStoreId = `store_${randomBytes(6).toString('hex')}`;
  await commerce.h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
    [otherStoreId, scope.tenant, 'Second store', 'active', new Date().toISOString()],
  );
  const foreign = await commerce.readRows('catalog', 'products', undefined, {
    tenant: scope.tenant,
    store: otherStoreId,
  });
  assert.equal(foreign.items.length, 0, 'a second store scope sees none of the first store products');

  // Silence unused collection until a later collection-filter assertion is added beside category.
  assert.equal(typeof collection.id, 'string');

  await commerce.h.stop();
});
