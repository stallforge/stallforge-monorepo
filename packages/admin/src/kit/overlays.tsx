import { AlertDialog as BaseAlertDialog } from '@base-ui/react/alert-dialog';
import { Collapsible } from '@base-ui/react/collapsible';
import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Drawer } from '@base-ui/react/drawer';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { isValidElement, type ReactNode, useEffect, useMemo, useState } from 'react';
import { Button } from './button.tsx';

export type MenuItem = { id: string; label: string; onSelect: () => void; danger?: boolean };

export type MenuProps = {
  trigger: ReactNode;
  items: readonly MenuItem[];
  label: string;
};

export function Menu({ trigger, items, label }: MenuProps) {
  // Merge menu trigger props onto the caller's control (usually a Button). A wrapping
  // <span> cannot host aria-expanded / aria-haspopup under axe's aria-allowed-attr rule.
  const triggerElement = isValidElement(trigger) ? trigger : <button type="button">{trigger}</button>;
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger className="ds-menu-trigger" render={triggerElement} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="ds-overlay-positioner">
          <BaseMenu.Popup className="ds-menu-popup" aria-label={label}>
            {items.map((item) => (
              <BaseMenu.Item
                key={item.id}
                className="ds-menu-item"
                data-tone={item.danger ? 'danger' : undefined}
                onClick={item.onSelect}
              >
                {item.label}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export type ContextMenuProps = {
  children: ReactNode;
  items: readonly MenuItem[];
  label: string;
};

export function ContextMenu({ children, items, label }: ContextMenuProps) {
  return (
    <BaseContextMenu.Root>
      <BaseContextMenu.Trigger className="ds-context-trigger" render={<div />}>
        {children}
      </BaseContextMenu.Trigger>
      <BaseContextMenu.Portal>
        <BaseContextMenu.Positioner className="ds-overlay-positioner">
          <BaseContextMenu.Popup className="ds-menu-popup" aria-label={label}>
            {items.map((item) => (
              <BaseContextMenu.Item key={item.id} className="ds-menu-item" onClick={item.onSelect}>
                {item.label}
              </BaseContextMenu.Item>
            ))}
          </BaseContextMenu.Popup>
        </BaseContextMenu.Positioner>
      </BaseContextMenu.Portal>
    </BaseContextMenu.Root>
  );
}

export type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  actions?: ReactNode;
};

export function Dialog({ open, onOpenChange, title, description, children, actions }: DialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="ds-scrim" />
        <BaseDialog.Popup className="ds-dialog">
          <BaseDialog.Title className="ds-dialog-title">{title}</BaseDialog.Title>
          {description === undefined ? null : (
            <BaseDialog.Description className="ds-dialog-description">{description}</BaseDialog.Description>
          )}
          <div className="ds-dialog-body">{children}</div>
          {actions === undefined ? null : <div className="ds-dialog-actions">{actions}</div>}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export type AlertDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void | Promise<void>;
  level: 1 | 2 | 3;
  typeToConfirm?: { text: string; label: string };
  tone?: 'default' | 'danger';
};

export function AlertDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  level,
  typeToConfirm,
  tone = 'default',
}: AlertDialogProps) {
  const [typed, setTyped] = useState('');
  // Level 2 (data loss) and level 3 gate on an exact typed match when typeToConfirm is set.
  const needsType = (level === 2 || level === 3) && typeToConfirm !== undefined;
  const canConfirm = !needsType || typed === (typeToConfirm?.text ?? '');
  useEffect(() => {
    if (!open) setTyped('');
  }, [open]);
  return (
    <BaseAlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseAlertDialog.Portal>
        <BaseAlertDialog.Backdrop className="ds-scrim" />
        <BaseAlertDialog.Popup className="ds-dialog" data-tone={tone}>
          <BaseAlertDialog.Title className="ds-dialog-title">{title}</BaseAlertDialog.Title>
          <BaseAlertDialog.Description className="ds-dialog-description">{description}</BaseAlertDialog.Description>
          {needsType ? (
            <label className="ds-field">
              <span className="ds-field-label">{typeToConfirm.label}</span>
              <input
                className="ds-input"
                value={typed}
                onChange={(event) => setTyped(event.currentTarget.value)}
                autoComplete="off"
              />
            </label>
          ) : null}
          <div className="ds-dialog-actions">
            <BaseAlertDialog.Close render={<Button variant="secondary" />}>{cancelLabel}</BaseAlertDialog.Close>
            <Button
              variant={tone === 'danger' ? 'danger' : 'primary'}
              disabled={!canConfirm}
              onClick={() => {
                void onConfirm();
                onOpenChange(false);
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </BaseAlertDialog.Popup>
      </BaseAlertDialog.Portal>
    </BaseAlertDialog.Root>
  );
}

export type SidePanelProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
};

export function SidePanel({ open, onOpenChange, title, children }: SidePanelProps) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Portal>
        <Drawer.Backdrop className="ds-scrim" />
        <Drawer.Popup className="ds-side-panel">
          <Drawer.Title className="ds-dialog-title">{title}</Drawer.Title>
          <div className="ds-side-panel-body">{children}</div>
        </Drawer.Popup>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

export type PopoverProps = {
  trigger: ReactNode;
  title?: string;
  children: ReactNode;
};

export function Popover({ trigger, title, children }: PopoverProps) {
  return (
    <BasePopover.Root>
      <BasePopover.Trigger className="ds-popover-trigger" render={<span />}>
        {trigger}
      </BasePopover.Trigger>
      <BasePopover.Portal>
        <BasePopover.Positioner className="ds-overlay-positioner">
          <BasePopover.Popup className="ds-popover">
            {title === undefined ? null : <BasePopover.Title className="ds-popover-title">{title}</BasePopover.Title>}
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

export type TooltipProps = { content: string; children: ReactNode };

export function Tooltip({ content, children }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger className="ds-tooltip-trigger" render={<span />}>
        {children}
      </BaseTooltip.Trigger>
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner className="ds-overlay-positioner">
          <BaseTooltip.Popup className="ds-tooltip">{content}</BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

export type ToastItem = { id: string; tone: 'info' | 'success' | 'danger'; text: string };

export type ToastRegionProps = {
  items: readonly ToastItem[];
  onDismiss: (id: string) => void;
  dismissLabel: string;
};

export function ToastRegion({ items, onDismiss, dismissLabel }: ToastRegionProps) {
  const visible = items.slice(0, 3);
  return (
    <div className="ds-toast-region" role="status" aria-live="polite">
      {visible.map((item) => (
        <Toast key={item.id} item={item} dismissLabel={dismissLabel} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

export type ToastProps = {
  item: ToastItem;
  dismissLabel: string;
  onDismiss: (id: string) => void;
};

export function Toast({ item, dismissLabel, onDismiss }: ToastProps) {
  return (
    <div className="ds-toast" data-tone={item.tone}>
      <p>{item.text}</p>
      <button type="button" className="ds-toast-dismiss" onClick={() => onDismiss(item.id)}>
        {dismissLabel}
      </button>
    </div>
  );
}

export type TabItem = { id: string; label: string; panel: ReactNode };

export type TabsProps = { items: readonly TabItem[]; label: string; value?: string; onChange?: (id: string) => void };

export function Tabs({ items, label, value, onChange }: TabsProps) {
  return (
    <BaseTabs.Root
      value={value}
      onValueChange={(next) => onChange?.(String(next))}
      className="ds-tabs"
      aria-label={label}
    >
      <BaseTabs.List className="ds-tabs-list">
        {items.map((item) => (
          <BaseTabs.Tab key={item.id} value={item.id} className="ds-tabs-tab">
            {item.label}
          </BaseTabs.Tab>
        ))}
      </BaseTabs.List>
      {items.map((item) => (
        <BaseTabs.Panel key={item.id} value={item.id} className="ds-tabs-panel">
          {item.panel}
        </BaseTabs.Panel>
      ))}
    </BaseTabs.Root>
  );
}

export type NavItemProps = { href: string; label: string; current?: boolean };

export function NavItem({ href, label, current }: NavItemProps) {
  return (
    <a href={href} className="ds-nav-item" aria-current={current ? 'page' : undefined}>
      {label}
    </a>
  );
}

export type NavGroupProps = { label: string; children: ReactNode; defaultOpen?: boolean };

export function NavGroup({ label, children, defaultOpen = true }: NavGroupProps) {
  return (
    <Collapsible.Root defaultOpen={defaultOpen} className="ds-nav-group">
      <Collapsible.Trigger className="ds-nav-group-trigger">{label}</Collapsible.Trigger>
      <Collapsible.Panel className="ds-nav-group-panel">{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

export type SidebarProps = { children: ReactNode; label?: string };

export function Sidebar({ children, label = 'Main' }: SidebarProps) {
  return (
    <nav className="ds-sidebar" aria-label={label}>
      {children}
    </nav>
  );
}

export type CommandPaletteItem = { id: string; label: string; onSelect: () => void };

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly CommandPaletteItem[];
  label: string;
  placeholder: string;
};

export function CommandPalette({ open, onOpenChange, items, label, placeholder }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(
    () => items.filter((item) => item.label.toLowerCase().includes(query.trim().toLowerCase())),
    [items, query],
  );
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={label}>
      <input
        className="ds-input"
        value={query}
        placeholder={placeholder}
        onChange={(event) => setQuery(event.currentTarget.value)}
        aria-label={placeholder}
      />
      <ul className="ds-command-list">
        {filtered.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="ds-command-item"
              onClick={() => {
                item.onSelect();
                onOpenChange(false);
              }}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

export type PaginationProps = {
  label: string;
  olderLabel: string;
  newerLabel: string;
  onOlder?: () => void;
  onNewer?: () => void;
  olderDisabled?: boolean;
  newerDisabled?: boolean;
};

export function Pagination({
  label,
  olderLabel,
  newerLabel,
  onOlder,
  onNewer,
  olderDisabled,
  newerDisabled,
}: PaginationProps) {
  return (
    <nav className="ds-pagination" aria-label={label}>
      <Button type="button" variant="secondary" disabled={olderDisabled} onClick={onOlder}>
        {olderLabel}
      </Button>
      <Button type="button" variant="secondary" disabled={newerDisabled} onClick={onNewer}>
        {newerLabel}
      </Button>
    </nav>
  );
}

export type RecoveryCodesProps = {
  codes: readonly string[];
  copyLabel: string;
  downloadLabel: string;
  confirmLabel: string;
  onCopy: () => void;
  onDownload: () => void;
  onConfirm: () => void;
};

export function RecoveryCodes({
  codes,
  copyLabel,
  downloadLabel,
  confirmLabel,
  onCopy,
  onDownload,
  onConfirm,
}: RecoveryCodesProps) {
  return (
    <div className="ds-recovery">
      <ol className="ds-recovery-list">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ol>
      <div className="ds-recovery-actions">
        <Button type="button" variant="secondary" onClick={onCopy}>
          {copyLabel}
        </Button>
        <Button type="button" variant="secondary" onClick={onDownload}>
          {downloadLabel}
        </Button>
        <Button type="button" variant="primary" onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}

export type QrCodeProps = { label: string; children?: ReactNode };

export function QrCode({ label, children }: QrCodeProps) {
  return (
    <div className="ds-qr" role="img" aria-label={label}>
      {children}
    </div>
  );
}
