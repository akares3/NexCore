import type { ReactElement } from 'react';
import { ChevronLeft } from 'lucide-react';
import type { AppRouteId, BreadcrumbItem } from '../router.js';

export interface BreadcrumbsProps {
  items: readonly BreadcrumbItem[];
  onNavigate?: (route: AppRouteId, href?: string) => void;
  className?: string;
}

/**
 * RTL-aware breadcrumb trail reflecting current section, screen, and active record.
 */
export function Breadcrumbs(props: BreadcrumbsProps): ReactElement | null {
  if (props.items.length === 0) {
    return null;
  }

  return (
    <nav aria-label="مسار التنقل" className={`flex flex-wrap items-center gap-1.5 text-xs ${props.className ?? ''}`}>
      <ol className="flex flex-wrap items-center gap-1.5">
        {props.items.map((item, idx) => {
          const isLast = idx === props.items.length - 1;
          const canNavigate = Boolean(!item.current && item.route && props.onNavigate);

          return (
            <li key={`${item.label}-${idx}`} className="inline-flex items-center gap-1.5">
              {idx > 0 ? (
                <ChevronLeft
                  className="h-3.5 w-3.5 text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
              ) : null}
              {canNavigate && item.route ? (
                <button
                  type="button"
                  onClick={() => props.onNavigate?.(item.route as AppRouteId, item.href)}
                  className="rounded px-1 py-0.5 font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  {item.label}
                </button>
              ) : (
                <span
                  aria-current={item.current || isLast ? 'page' : undefined}
                  className={
                    item.current || isLast
                      ? 'font-bold text-[var(--ink-primary)]'
                      : 'font-medium text-[var(--ink-secondary)]'
                  }
                >
                  {item.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
