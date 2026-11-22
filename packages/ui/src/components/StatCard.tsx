import type { ReactElement, ReactNode } from 'react';
import type { BadgeTone } from './Badge.js';
import { Card } from './Card.js';

const ICON_TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
  success: 'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
  warning: 'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
  danger: 'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]',
  info: 'bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]',
};

export interface StatCardProps {
  label: string;
  value: string;
  hint?: string;
  icon: ReactNode;
  tone?: BadgeTone;
  className?: string;
}

/**
 * KPI metric card with tabular numerals and semantic status icon tint.
 */
export function StatCard(props: StatCardProps): ReactElement {
  const cls = ICON_TONE_CLASSES[props.tone ?? 'neutral'];
  return (
    <Card
      className={`p-[var(--card-pad)] transition-colors hover:border-[var(--outline-strong)] ${props.className ?? ''}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">{props.label}</p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-[var(--ink-primary)] tabular-nums">
            {props.value}
          </p>
          {props.hint ? (
            <p className="mt-1 text-xs text-[var(--ink-muted)]">{props.hint}</p>
          ) : null}
        </div>
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] ${cls}`}
        >
          {props.icon}
        </div>
      </div>
    </Card>
  );
}
