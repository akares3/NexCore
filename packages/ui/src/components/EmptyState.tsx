import type { ReactElement, ReactNode } from 'react';
import { Card } from './Card.js';

export interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

/**
 * Standardized empty-state card with optional primary recovery action.
 */
export function EmptyState(props: EmptyStateProps): ReactElement {
  return (
    <Card className={`flex flex-col items-center justify-center p-10 text-center ${props.className ?? ''}`}>
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-[var(--radius-card)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]">
        {props.icon}
      </div>
      <h3 className="text-base font-bold text-[var(--ink-primary)]">{props.title}</h3>
      <p className="mt-1 max-w-md text-sm text-[var(--ink-secondary)]">{props.description}</p>
      {props.action ? <div className="mt-4">{props.action}</div> : null}
    </Card>
  );
}
