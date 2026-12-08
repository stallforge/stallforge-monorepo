import { copy } from '../copy/shop.ts';
import { DEFAULT_SORT, type ListingForm } from '../lib/listing.ts';

type Entity = { id: string; name: string };

export function Filters({
  form,
  currency,
  categories,
  collections,
}: {
  form: ListingForm;
  currency: string;
  categories: Entity[] | null;
  collections: Entity[] | null;
}) {
  return (
    <details className="filters">
      <summary>{copy.filters}</summary>
      <form method="get" action="/shop" className="filters-form">
        {categories === null ? (
          <p role="alert">{copy.filtersError}</p>
        ) : (
          <fieldset>
            <legend>{copy.category}</legend>
            <label>
              <input type="radio" name="category" value="" defaultChecked={form.category === undefined} />
              {copy.all}
            </label>
            {categories.map((entry) => (
              <label key={entry.id}>
                <input type="radio" name="category" value={entry.id} defaultChecked={form.category === entry.id} />
                {entry.name}
              </label>
            ))}
          </fieldset>
        )}
        {collections === null ? null : (
          <label>
            {copy.collection}
            <select name="collection" defaultValue={form.collection ?? ''}>
              <option value="">{copy.all}</option>
              {collections.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {copy.tag}
          <input name="tag" defaultValue={form.tag ?? ''} autoComplete="off" />
        </label>
        <label>
          <input type="checkbox" name="available" value="true" defaultChecked={form.available === true} />
          {copy.inStockOnly}
        </label>
        <label>
          {copy.minPrice(currency)}
          <input name="min" inputMode="decimal" defaultValue={form.min ?? ''} />
        </label>
        <label>
          {copy.maxPrice(currency)}
          <input name="max" inputMode="decimal" defaultValue={form.max ?? ''} />
        </label>
        <label>
          {copy.sort}
          <select name="sort" defaultValue={form.sort ?? DEFAULT_SORT}>
            <option value="newest">{copy.sortNewest}</option>
            <option value="title">{copy.sortTitle}</option>
            <option value="price_asc">{copy.sortPriceAsc}</option>
            <option value="price_desc">{copy.sortPriceDesc}</option>
          </select>
        </label>
        <button type="submit" className="button">
          {copy.apply}
        </button>
        <a href="/shop">{copy.clearFilters}</a>
      </form>
    </details>
  );
}
