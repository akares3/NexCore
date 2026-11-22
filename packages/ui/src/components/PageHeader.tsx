import type { ReactElement, ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  breadcrumbs?: ReactNode;
  className?: string;
}

/**
 * Standard Fiori/Espresso page header with optional breadcrumbs and action bar.
 */
export function PageHeader(props: PageHeaderProps): ReactElement {
  return (
    <div className={`mb-5 space-y-2 ${props.className ?? ''}`}>
      {props.breadcrumbs ? <div>{props.breadcrumbs}</div> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[var(--ink-primary)]">{props.title}</h2>
          {props.subtitle ? (
            <p className="mt-0.5 text-sm text-[var(--ink-secondary)]">{props.subtitle}</p>
          ) : null}
        </div>
        {props.actions ? (
          <div className="flex flex-wrap items-center gap-[var(--touch-gap)]">
            {props.actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}
