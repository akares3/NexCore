import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'default' | 'sm' | 'icon';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--ink-primary)] text-[var(--ink-on-accent)] border-transparent shadow-[var(--elevation-sm)] hover:opacity-90',
  secondary:
    'bg-[var(--surface-base)] text-[var(--ink-primary)] border-[var(--outline-strong)] shadow-[var(--elevation-sm)] hover:bg-[var(--surface-hover)]',
  ghost:
    'bg-transparent text-[var(--ink-secondary)] border-transparent hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]',
  danger:
    'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] border-[var(--tone-danger-border)] hover:opacity-90',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  default: 'min-h-[var(--control-height)] px-3.5 py-1.5 text-sm gap-2',
  sm: 'min-h-[var(--control-height)] px-2.5 py-1 text-xs gap-1.5',
  icon: 'min-h-[var(--control-height)] min-w-[var(--control-height)] p-2',
};

/**
 * Espresso-Fiori button adhering to active density control height (44px Cozy / 32px Compact).
 */
export function Button(props: ButtonProps): ReactElement {
  const {
    variant = 'primary',
    size = 'default',
    loading = false,
    icon,
    children,
    className = '',
    type = 'button',
    disabled,
    ...rest
  } = props;

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center rounded-[var(--radius-control)] border font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...rest}
    >
      {icon ? <span className="shrink-0">{icon}</span> : null}
      {children}
    </button>
  );
}
