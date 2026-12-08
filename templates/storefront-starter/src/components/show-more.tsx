'use client';

import { useRef, useState, useTransition } from 'react';
import { loadMore } from '../app/actions/listing.ts';
import { copy } from '../copy/shop.ts';
import type { ListingForm } from '../lib/listing.ts';

type Card = {
  id: string;
  handle: string;
  title: string;
  image: string | null;
  priceText: string | null;
  available: boolean;
  from: string | null;
};

export function ShowMore({
  href,
  cursor,
  params,
  currency,
}: {
  href: string;
  cursor: string;
  params: ListingForm;
  currency: string;
}) {
  const [extra, setExtra] = useState<Card[]>([]);
  const [next, setNext] = useState<string | null>(cursor);
  const [announce, setAnnounce] = useState('');
  const [pending, start] = useTransition();
  const firstNew = useRef<HTMLLIElement | null>(null);

  if (next === null && extra.length === 0) return null;
  return (
    <div className="show-more">
      {extra.length > 0 ? (
        <ul className="grid">
          {extra.map((card, index) => (
            <li key={card.id} className="card-wrap" ref={index === 0 ? firstNew : undefined}>
              <a className="card" href={`/products/${encodeURIComponent(card.handle)}`}>
                <span className="card-image">
                  {card.image === null ? (
                    <span className="card-ground">{card.title}</span>
                  ) : (
                    <img src={card.image} alt="" loading="lazy" />
                  )}
                </span>
                <span className="card-title">{card.title}</span>
                {!card.available && <span className="card-stock">{copy.soldOut}</span>}
                {card.priceText !== null && (
                  <span className="card-price">
                    {card.from ? `${card.from} ` : ''}
                    {card.priceText}
                  </span>
                )}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      <p role="status" className="visually-hidden">
        {announce}
      </p>
      {next ? (
        <a
          className="button-secondary"
          href={href}
          aria-disabled={pending || undefined}
          onClick={(event) => {
            event.preventDefault();
            start(async () => {
              const page = await loadMore({ params, cursor: next, currency });
              if (!page.ok) {
                setAnnounce(copy.listError);
                return;
              }
              setExtra((previous) => [...previous, ...page.cards]);
              setNext(page.nextCursor);
              setAnnounce(copy.moreLoaded(page.cards.length));
              queueMicrotask(() => firstNew.current?.querySelector('a')?.focus());
            });
          }}
        >
          {copy.showMore}
        </a>
      ) : null}
    </div>
  );
}
