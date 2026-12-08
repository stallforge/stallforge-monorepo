import { toMinor } from './money.ts';

export const PAGE_SIZE = 12;
export const SORTS = ['newest', 'title', 'price_asc', 'price_desc'] as const;
export type Sort = (typeof SORTS)[number];
export const DEFAULT_SORT: Sort = 'title';

const CURSOR = /^[A-Za-z0-9_=.~-]{1,512}$/; // base64url JSON cursor from the catalog list
const OPAQUE = /^[A-Za-z0-9_.~-]{1,100}$/; // category and collection ids, tags
const TAG = /^[^\s&=#?]{1,100}$/;
const MAX_VALUE = 200;

export type ListingForm = {
  category?: string;
  collection?: string;
  tag?: string;
  available?: boolean;
  min?: string;
  max?: string;
  sort?: Sort;
};

export type ListingInput = {
  currency: string;
  limit: number;
  sort: Sort;
  category?: string;
  collection?: string;
  tag?: string;
  available?: 'true';
  price_min?: string;
  price_max?: string;
  cursor?: string;
};
export type Chip = { label: string; removeHref: string };
export type Parsed = { input: ListingInput; chips: Chip[]; dropped: string[]; form: ListingForm };
type Params = Record<string, string | string[] | undefined>;

const first = (params: Params, key: string): string | undefined => {
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
};

/** Pure: the same form always gives the same query string, in a fixed key order. */
export function serializeListing(form: ListingForm, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams();
  for (const key of ['category', 'collection', 'tag'] as const) if (form[key]) query.set(key, form[key] as string);
  if (form.available) query.set('available', 'true');
  if (form.min) query.set('min', form.min);
  if (form.max) query.set('max', form.max);
  if (form.sort && form.sort !== DEFAULT_SORT) query.set('sort', form.sort);
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}

export function parseListing(
  params: Params,
  { currency, basePath = '/shop' }: { currency: string; basePath?: string },
): Parsed {
  const dropped: string[] = [];
  const form: ListingForm = {};
  const take = (key: 'category' | 'collection' | 'tag', pattern: RegExp) => {
    const value = first(params, key);
    if (value === undefined || value === '') return;
    if (value.length > MAX_VALUE || !pattern.test(value)) dropped.push(key);
    else form[key] = value;
  };
  take('category', OPAQUE);
  take('collection', OPAQUE);
  take('tag', TAG);

  const available = first(params, 'available');
  if (available === 'true') form.available = true;
  else if (available !== undefined && available !== '') dropped.push('available');

  const sort = first(params, 'sort');
  if (sort !== undefined && sort !== '') {
    if ((SORTS as readonly string[]).includes(sort)) form.sort = sort as Sort;
    else dropped.push('sort');
  }

  let min: string | null | undefined;
  let max: string | null | undefined;
  for (const key of ['min', 'max'] as const) {
    const raw = first(params, key);
    if (raw === undefined || raw === '') continue;
    const minor = raw.length > MAX_VALUE ? null : toMinor(raw, currency);
    if (minor === null) dropped.push(key);
    else if (key === 'min') min = minor;
    else max = minor;
    if (minor !== null) form[key] = raw.trim();
  }
  // A range whose bounds are reversed means nothing: drop both. Digit strings compare by length, then text.
  if (min && max && (min.length > max.length || (min.length === max.length && min > max))) {
    delete form.min;
    delete form.max;
    min = undefined;
    max = undefined;
    dropped.push('min', 'max');
  }

  const cursorRaw = first(params, 'cursor');
  let cursor: string | undefined;
  if (cursorRaw !== undefined && cursorRaw !== '') {
    if (cursorRaw.length <= 512 && CURSOR.test(cursorRaw)) cursor = cursorRaw;
    else dropped.push('cursor');
  }

  const input: ListingInput = { currency, limit: PAGE_SIZE, sort: form.sort ?? DEFAULT_SORT };
  if (form.category) input.category = form.category;
  if (form.collection) input.collection = form.collection;
  if (form.tag) input.tag = form.tag;
  if (form.available) input.available = 'true';
  if (min) input.price_min = min;
  if (max) input.price_max = max;
  if (cursor) input.cursor = cursor;

  // One chip per active filter; each Remove link keeps every other parameter.
  const chips: Chip[] = [];
  const removable: Array<[keyof ListingForm, string]> = [
    ['category', 'Category'],
    ['collection', 'Collection'],
    ['tag', 'Tag'],
    ['available', 'In stock only'],
    ['min', 'Minimum price'],
    ['max', 'Maximum price'],
  ];
  for (const [key, label] of removable) {
    if (form[key] === undefined) continue;
    const rest: ListingForm = { ...form };
    delete rest[key];
    chips.push({
      label: key === 'available' ? label : `${label}: ${String(form[key])}`,
      removeHref: `${basePath}${serializeListing(rest)}`,
    });
  }
  return { input, chips, dropped, form };
}
