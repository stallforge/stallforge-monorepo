import { Button as BaseButton } from '@base-ui/react/button';
import type { ComponentProps } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

type Base = Omit<ComponentProps<typeof BaseButton>, 'className' | 'style' | 'render'>;

export type ButtonProps = Base & {
  variant?: ButtonVariant;
  /** While true the button stays focusable and announces itself as disabled; the caller changes the text. */
  busy?: boolean;
  shape?: 'text' | 'icon';
};

export function Button({
  variant = 'secondary',
  busy = false,
  disabled = false,
  shape = 'text',
  children,
  ...rest
}: ButtonProps) {
  return (
    <BaseButton
      {...rest}
      disabled={disabled || busy}
      focusableWhenDisabled={busy}
      className="ds-button"
      data-variant={variant}
      data-shape={shape}
      data-busy={busy ? '' : undefined}
    >
      {children}
    </BaseButton>
  );
}

export type IconButtonProps = Omit<ButtonProps, 'children' | 'aria-label' | 'shape'> & {
  /** Required: an icon-only control has no other name. */
  label: string;
  icon: ComponentProps<typeof BaseButton>['children'];
};

export function IconButton({ label, icon, variant = 'ghost', ...rest }: IconButtonProps) {
  return (
    <Button {...rest} variant={variant} aria-label={label} shape="icon">
      {icon}
    </Button>
  );
}
