import type { ReactElement, ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  className?: string;
  padded?: boolean;
  onClick?: () => void;
}

/**
 * Calm surface container following Espresso-Fiori elevation and hairline borders.
 */
export function Card(props: CardProps): ReactElement {
  const padClass = props.padded ? 'p-[var(--card-pad)]' : '';
  return (
    <div
      onClick={props.onClick}
      className={`rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] shadow-[var(--elevation-sm)] ${padClass} ${props.className ?? ''}`}
    >
      {props.children}
    </div>
  );
}
