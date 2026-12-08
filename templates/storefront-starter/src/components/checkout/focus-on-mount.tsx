'use client';

import { type ReactNode, useEffect, useRef } from 'react';

export function FocusOnMount({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const heading = ref.current?.querySelector('h1');
    if (heading instanceof HTMLElement) heading.focus();
  }, []);
  return <div ref={ref}>{children}</div>;
}
