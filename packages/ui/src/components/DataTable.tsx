import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Inbox } from 'lucide-react';
import { Card } from './Card.js';
import { EmptyState } from './EmptyState.js';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'start' | 'end' | 'center';
  numeric?: boolean;
  sortable?: boolean;
  sortValue?: (row: T) => string | number | null | undefined;
  width?: string;
  render: (row: T) => ReactNode;
}

export interface DataTableProps<T> {
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  getRowKey: (row: T, index: number) => string;
  onRowClick?: (row: T) => void;
  sortBy?: string | null;
  sortDir?: 'asc' | 'desc';
  onSortChange?: (key: string, nextDir: 'asc' | 'desc') => void;
  loading?: boolean;
  loadingText?: string;
  emptyState?: ReactNode;
  emptyTitle?: string;
  emptyDescription?: string;
  caption?: string;
  className?: string;
}

const ALIGN_CLASSES: Record<'start' | 'end' | 'center', string> = {
  start: 'text-start',
  end: 'text-end',
  center: 'text-center',
};

function compareSortValues(
  a: string | number | null | undefined,
  b: string | number | null | undefined,
): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  return String(a).localeCompare(String(b), 'ar');
}

/**
 * Enterprise Fiori/Espresso data grid with density-aware row height, tabular numerals,
 * sortable columns, loading skeleton state, and empty state fallback.
 */
export function DataTable<T>(props: DataTableProps<T>): ReactElement {
  const [internalSortBy, setInternalSortBy] = useState<string | null>(null);
  const [internalSortDir, setInternalSortDir] = useState<'asc' | 'desc'>('asc');

  const activeSortBy = props.sortBy !== undefined ? props.sortBy : internalSortBy;
  const activeSortDir = props.sortDir !== undefined ? props.sortDir : internalSortDir;

  const displayedRows = useMemo(() => {
    if (props.onSortChange || !activeSortBy) {
      return props.rows;
    }
    const col = props.columns.find((c) => c.key === activeSortBy);
    if (!col || !col.sortValue) {
      return props.rows;
    }
    const extract = col.sortValue;
    const copy = [...props.rows];
    copy.sort((left, right) => {
      const cmp = compareSortValues(extract(left), extract(right));
      return activeSortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [props.rows, props.columns, props.onSortChange, activeSortBy, activeSortDir]);

  const handleHeaderClick = (col: DataTableColumn<T>): void => {
    if (!col.sortable) return;
    const nextDir: 'asc' | 'desc' =
      activeSortBy === col.key && activeSortDir === 'asc' ? 'desc' : 'asc';
    if (props.onSortChange) {
      props.onSortChange(col.key, nextDir);
      return;
    }
    setInternalSortBy(col.key);
    setInternalSortDir(nextDir);
  };

  if (props.loading) {
    return (
      <Card className={`p-8 text-center ${props.className ?? ''}`}>
        <p className="text-sm font-medium text-[var(--ink-secondary)]">
          {props.loadingText ?? 'جارٍ تحميل البيانات...'}
        </p>
      </Card>
    );
  }

  if (displayedRows.length === 0) {
    if (props.emptyState) {
      return <>{props.emptyState}</>;
    }
    return (
      <EmptyState
        icon={<Inbox className="h-5 w-5" aria-hidden="true" />}
        title={props.emptyTitle ?? 'لا توجد بيانات مطابقة'}
        description={props.emptyDescription ?? 'جرّب تعديل الفلاتر أو إضافة سجل جديد.'}
        className={props.className}
      />
    );
  }

  return (
    <Card className={`overflow-hidden ${props.className ?? ''}`}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          {props.caption ? <caption className="sr-only">{props.caption}</caption> : null}
          <thead className="sticky top-0 z-10 border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-secondary)]">
            <tr>
              {props.columns.map((col) => {
                const isSorted = activeSortBy === col.key;
                const ariaSort = col.sortable
                  ? isSorted
                    ? activeSortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none'
                  : undefined;

                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={ariaSort}
                    style={col.width ? { width: col.width } : undefined}
                    className={`px-3.5 py-2.5 whitespace-nowrap ${ALIGN_CLASSES[col.align ?? 'start']}`}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        onClick={() => handleHeaderClick(col)}
                        className="inline-flex items-center gap-1 font-semibold text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                      >
                        <span>{col.header}</span>
                        {isSorted ? (
                          activeSortDir === 'asc' ? (
                            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
                        )}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--outline-subtle)]">
            {displayedRows.map((row, idx) => {
              const rowKey = props.getRowKey(row, idx);
              const clickable = Boolean(props.onRowClick);
              return (
                <tr
                  key={rowKey}
                  onClick={clickable ? () => props.onRowClick?.(row) : undefined}
                  className={`transition-colors ${
                    clickable
                      ? 'cursor-pointer hover:bg-[var(--surface-hover)]'
                      : 'hover:bg-[var(--surface-subtle)]'
                  }`}
                >
                  {props.columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-3.5 py-[var(--table-row-py)] text-[var(--ink-primary)] ${
                        ALIGN_CLASSES[col.align ?? 'start']
                      } ${col.numeric ? 'tabular-nums' : ''}`}
                    >
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
