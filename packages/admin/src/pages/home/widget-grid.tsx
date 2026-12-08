import type { ReactNode } from 'react';
import type { Placed } from './model.ts';

export function WidgetGrid({
  placed,
  label,
  childrenFor,
}: {
  placed: readonly Placed[];
  label: string;
  childrenFor: (item: Placed) => ReactNode;
}) {
  return (
    <section className="sf-home-grid" aria-label={label}>
      {placed.map((item) => (
        <section
          key={item.widget.id}
          className="sf-home-widget"
          data-span={item.span}
          aria-label={item.widget.title_key}
        >
          {childrenFor(item)}
        </section>
      ))}
    </section>
  );
}
