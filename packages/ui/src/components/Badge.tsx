import type { ReactElement, ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const BADGE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    'bg-[var(--surface-subtle)] text-[var(--ink-secondary)] border-[var(--outline-subtle)]',
  success:
    'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)] border-[var(--tone-success-border)]',
  warning:
    'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)] border-[var(--tone-warning-border)]',
  danger:
    'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] border-[var(--tone-danger-border)]',
  info:
    'bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)] border-[var(--tone-info-border)]',
};

export interface BadgeProps {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}

/**
 * Soft-tinted semantic status pill reserving color strictly for status meaning.
 */
export function Badge(props: BadgeProps): ReactElement {
  const tone = props.tone ?? 'neutral';
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${BADGE_CLASSES[tone]} ${props.className ?? ''}`}
    >
      {props.children}
    </span>
  );
}
