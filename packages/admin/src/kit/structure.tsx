import { Meter as BaseMeter } from '@base-ui/react/meter';
import { Progress as BaseProgress } from '@base-ui/react/progress';
import { ScrollArea } from '@base-ui/react/scroll-area';
import type { ReactNode } from 'react';

export type BadgeProps = {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
};

export function Badge({ children, tone = 'neutral' }: BadgeProps) {
  return (
    <span className="ds-badge" data-tone={tone}>
      {children}
    </span>
  );
}

export type BannerProps = {
  title: string;
  children?: ReactNode;
  tone?: 'info' | 'success' | 'warning' | 'danger';
};

export function Banner({ title, children, tone = 'info' }: BannerProps) {
  return (
    <div className="ds-banner" data-tone={tone} role="status">
      <strong className="ds-banner-title">{title}</strong>
      {children === undefined ? null : <div className="ds-banner-body">{children}</div>}
    </div>
  );
}

export type SkeletonProps = { label: string };

export function Skeleton({ label }: SkeletonProps) {
  return <div className="ds-skeleton" role="status" aria-label={label} />;
}

export type ProgressProps = { value: number; label: string; max?: number };

export function Progress({ value, label, max = 100 }: ProgressProps) {
  return (
    <BaseProgress.Root value={value} max={max} aria-label={label} className="ds-progress">
      <BaseProgress.Track className="ds-progress-track">
        <BaseProgress.Indicator className="ds-progress-indicator" />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

export type MeterProps = { value: number; label: string; min?: number; max?: number };

export function Meter({ value, label, min = 0, max = 100 }: MeterProps) {
  return (
    <BaseMeter.Root value={value} min={min} max={max} aria-label={label} className="ds-meter">
      <BaseMeter.Track className="ds-meter-track">
        <BaseMeter.Indicator className="ds-meter-indicator" />
      </BaseMeter.Track>
    </BaseMeter.Root>
  );
}

export type BreadcrumbItem = { href?: string; label: string; current?: boolean };

export type BreadcrumbsProps = { items: readonly BreadcrumbItem[]; label: string };

export function Breadcrumbs({ items, label }: BreadcrumbsProps) {
  return (
    <nav aria-label={label} className="ds-breadcrumbs">
      <ol>
        {items.map((item) => (
          <li key={`${item.label}-${item.href ?? 'current'}`}>
            {item.current || item.href === undefined ? (
              <span aria-current={item.current ? 'page' : undefined}>{item.label}</span>
            ) : (
              <a href={item.href}>{item.label}</a>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export type PageHeaderProps = {
  title: string;
  description?: string;
  actions?: ReactNode;
};

export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="ds-page-header">
      <div>
        <h1 className="ds-page-title" data-page-heading tabIndex={-1}>
          {title}
        </h1>
        {description === undefined ? null : <p className="ds-page-description">{description}</p>}
      </div>
      {actions === undefined ? null : <div className="ds-page-actions">{actions}</div>}
    </header>
  );
}

export type EmptyStateProps = {
  title: string;
  description?: string;
  action?: ReactNode;
};

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="ds-empty">
      <h2 className="ds-empty-title">{title}</h2>
      {description === undefined ? null : <p className="ds-empty-description">{description}</p>}
      {action === undefined ? null : <div className="ds-empty-action">{action}</div>}
    </div>
  );
}

export type StatusPillProps = {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
  href?: string;
  onClick?: () => void;
};

/** Compact status chip for header rows; prefer Harbor Steel / semantic tones only. */
export function StatusPill({ children, tone = 'neutral', href, onClick }: StatusPillProps) {
  const className = `ds-status-pill${tone === 'neutral' ? '' : ` ds-status-pill--${tone}`}`;
  if (href !== undefined) {
    return (
      <a
        className={className}
        href={href}
        onClick={
          onClick
            ? (e) => {
                e.preventDefault();
                onClick();
              }
            : undefined
        }
      >
        {children}
      </a>
    );
  }
  if (onClick !== undefined) {
    return (
      <button type="button" className={className} onClick={onClick}>
        {children}
      </button>
    );
  }
  return <span className={className}>{children}</span>;
}

export type DetailCardProps = {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  labelledBy?: string;
};

/** Floating detail tray over a workspace — Tray shadow, raised surface, md radius. */
export function DetailCard({ title, children, actions, labelledBy }: DetailCardProps) {
  const titleId = labelledBy ?? 'ds-detail-card-title';
  return (
    <section className="ds-detail-card" aria-labelledby={titleId}>
      <header className="ds-detail-card-header">
        <h2 id={titleId} className="ds-detail-card-title">
          {title}
        </h2>
        {actions === undefined ? null : <div className="ds-detail-card-actions">{actions}</div>}
      </header>
      <div className="ds-detail-card-body">{children}</div>
    </section>
  );
}

export type KeyValueItem = { key: string; label: string; value: ReactNode };

export type KeyValueListProps = { items: readonly KeyValueItem[] };

export function KeyValueList({ items }: KeyValueListProps) {
  return (
    <dl className="ds-kv">
      {items.map((item) => (
        <div key={item.key} className="ds-kv-row">
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type KbdProps = { children: ReactNode };

export function Kbd({ children }: KbdProps) {
  return <kbd className="ds-kbd">{children}</kbd>;
}

export type ScrollRegionProps = { label: string; children: ReactNode };

export function ScrollRegion({ label, children }: ScrollRegionProps) {
  return (
    <ScrollArea.Root className="ds-scroll" aria-label={label}>
      <ScrollArea.Viewport className="ds-scroll-viewport">{children}</ScrollArea.Viewport>
      <ScrollArea.Scrollbar orientation="vertical" className="ds-scroll-bar">
        <ScrollArea.Thumb className="ds-scroll-thumb" />
      </ScrollArea.Scrollbar>
    </ScrollArea.Root>
  );
}
