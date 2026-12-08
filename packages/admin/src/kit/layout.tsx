import type { ElementType, ReactNode } from 'react';

export type SpaceToken = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8';
const SPACE: ReadonlySet<string> = new Set(['1', '2', '3', '4', '5', '6', '7', '8']);

function token(prefix: 'gap' | 'p' | 'px' | 'py', value: SpaceToken | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!SPACE.has(value)) {
    if (process.env.NODE_ENV !== 'production') {
      throw new RangeError(`unknown space token "${String(value)}"; use 1 to 8`);
    }
    return undefined;
  }
  return `ds-${prefix}-${value}`;
}

type BoxProps = {
  as?: ElementType;
  gap?: SpaceToken;
  padding?: SpaceToken;
  paddingInline?: SpaceToken;
  paddingBlock?: SpaceToken;
  children?: ReactNode;
};

const classes = (base: string, p: BoxProps) =>
  [base, token('gap', p.gap), token('p', p.padding), token('px', p.paddingInline), token('py', p.paddingBlock)]
    .filter(Boolean)
    .join(' ');

export function Stack({ as: Tag = 'div', children, ...p }: BoxProps) {
  return <Tag className={classes('ds-stack', p)}>{children}</Tag>;
}

export function Inline({ as: Tag = 'div', children, ...p }: BoxProps) {
  return <Tag className={classes('ds-inline', p)}>{children}</Tag>;
}

export function Grid({ as: Tag = 'div', columns, children, ...p }: BoxProps & { columns?: '1' | '2' | '3' | '4' }) {
  return (
    <Tag className={`${classes('ds-grid', p)}${columns === undefined ? '' : ` ds-cols-${columns}`}`}>{children}</Tag>
  );
}

export function Box({ as: Tag = 'div', children, ...p }: BoxProps) {
  return <Tag className={classes('ds-box', p)}>{children}</Tag>;
}
