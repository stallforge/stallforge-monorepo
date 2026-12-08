import { COPY } from '../copy/common.ts';

export default function NotFound() {
  return (
    <>
      <h1>{COPY.notFoundHeading}</h1>
      <p>{COPY.notFoundBody}</p>
      <search>
        <form className="search-form" action="/search" method="get">
          <label className="visually-hidden" htmlFor="not-found-search">
            {COPY.searchLabel}
          </label>
          <input id="not-found-search" type="search" name="q" autoComplete="off" />
          <button className="button" type="submit">
            {COPY.search}
          </button>
        </form>
      </search>
      <p>
        <a href="/products">{COPY.shop}</a>
        {' · '}
        <a href="/contact">{COPY.contact}</a>
      </p>
    </>
  );
}
