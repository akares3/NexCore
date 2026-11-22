import type { ReactElement, ReactNode, RefObject } from 'react';
import { RotateCcw, Search, X } from 'lucide-react';
import type { BadgeTone } from './Badge.js';
import { Card } from './Card.js';

export interface FilterChip {
  id: string;
  label: string;
  count?: number;
  tone?: BadgeTone;
}

export interface FilterBarProps {
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  searchInputRef?: RefObject<HTMLInputElement>;
  chips?: readonly FilterChip[];
  activeChip?: string;
  onChipChange?: (chipId: string) => void;
  onReset?: () => void;
  hasActiveFilters?: boolean;
  extra?: ReactNode;
  className?: string;
}

/**
 * Standardized search + one-click smart filter chip bar for back-office list screens.
 */
export function FilterBar(props: FilterBarProps): ReactElement {
  const showReset =
    Boolean(props.onReset) &&
    (props.hasActiveFilters || Boolean(props.search && props.search.trim().length > 0));

  return (
    <Card className={`p-3 ${props.className ?? ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-[var(--touch-gap)]">
        <div className="flex flex-1 flex-wrap items-center gap-[var(--touch-gap)]">
          {props.onSearchChange ? (
            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search
                className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <input
                ref={props.searchInputRef}
                type="search"
                value={props.search ?? ''}
                onChange={(e) => props.onSearchChange?.(e.target.value)}
                placeholder={props.searchPlaceholder ?? 'بحث سريع...'}
                aria-label={props.searchPlaceholder ?? 'بحث سريع'}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] pr-9 pl-8 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--ink-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
              />
              {props.search ? (
                <button
                  type="button"
                  onClick={() => props.onSearchChange?.('')}
                  aria-label="مسح البحث"
                  className="absolute left-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}

          {props.chips && props.chips.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="تصفية سريعة">
              {props.chips.map((chip) => {
                const active = props.activeChip === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => props.onChipChange?.(chip.id)}
                    className={`inline-flex min-h-[var(--control-height)] items-center gap-1.5 rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                        : 'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span>{chip.label}</span>
                    {typeof chip.count === 'number' ? (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                          active
                            ? 'bg-white/20 text-[var(--ink-on-accent)]'
                            : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                        }`}
                      >
                        {chip.count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-[var(--touch-gap)]">
          {props.extra}
          {showReset ? (
            <button
              type="button"
              onClick={props.onReset}
              className="inline-flex min-h-[var(--control-height)] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>إعادة ضبط</span>
            </button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
