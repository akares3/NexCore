import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Command, CornerDownLeft, Search, X } from 'lucide-react';
import { Badge } from './Badge.js';

export type AwesomeBarCategory = 'route' | 'action' | 'item' | 'customer' | 'order';

export interface AwesomeBarItem {
  id: string;
  category: AwesomeBarCategory;
  title: string;
  subtitle?: string;
  keywords?: readonly string[];
  badge?: string;
  shortcut?: string;
  onSelect?: () => void;
}

const CATEGORY_LABELS_AR: Record<AwesomeBarCategory, string> = {
  route: 'شاشة',
  action: 'إجراء سريع',
  item: 'صنف',
  customer: 'عميل',
  order: 'فاتورة',
};

const CATEGORY_LABELS_EN: Record<AwesomeBarCategory, string> = {
  route: 'Screen',
  action: 'Quick Action',
  item: 'Item',
  customer: 'Customer',
  order: 'Invoice',
};

function normalizeQueryText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

function scoreSubsequence(haystack: string, needle: string): number {
  if (!needle) return 0;
  let needleIdx = 0;
  let consecutive = 0;
  let bestRun = 0;
  for (let i = 0; i < haystack.length && needleIdx < needle.length; i += 1) {
    if (haystack[i] === needle[needleIdx]) {
      needleIdx += 1;
      consecutive += 1;
      if (consecutive > bestRun) bestRun = consecutive;
    } else {
      consecutive = 0;
    }
  }
  if (needleIdx < needle.length) return 0;
  return 10 + bestRun * 2;
}

function scoreTokenAgainstField(field: string, token: string, weight: number): number {
  if (!field) return 0;
  if (field === token) return 120 * weight;
  if (field.startsWith(token)) return 90 * weight;
  if (field.includes(` ${token}`)) return 70 * weight;
  if (field.includes(token)) return 45 * weight;
  const sub = scoreSubsequence(field, token);
  return sub > 0 ? sub * weight : 0;
}

/**
 * Pure fuzzy ranker for AwesomeBar command palette items (Arabic + Latin + SKU/phone tokens).
 */
export function rankAwesomeBarItems(
  items: readonly AwesomeBarItem[],
  query: string,
  limit = 12,
): AwesomeBarItem[] {
  const normalizedQuery = normalizeQueryText(query);
  if (!normalizedQuery) {
    return items.slice(0, limit);
  }

  const tokens = normalizedQuery.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return items.slice(0, limit);
  }

  const scored: Array<{ item: AwesomeBarItem; score: number }> = [];

  for (const item of items) {
    const titleNorm = normalizeQueryText(item.title);
    const subtitleNorm = normalizeQueryText(item.subtitle ?? '');
    const badgeNorm = normalizeQueryText(item.badge ?? '');
    const keywordsNorm = (item.keywords ?? []).map((kw) => normalizeQueryText(kw)).join(' ');

    let totalScore = 0;
    let allTokensMatched = true;

    for (const token of tokens) {
      const tokenScore = Math.max(
        scoreTokenAgainstField(titleNorm, token, 3),
        scoreTokenAgainstField(keywordsNorm, token, 2),
        scoreTokenAgainstField(subtitleNorm, token, 1.5),
        scoreTokenAgainstField(badgeNorm, token, 1),
      );
      if (tokenScore <= 0) {
        allTokensMatched = false;
        break;
      }
      totalScore += tokenScore;
    }

    if (allTokensMatched) {
      scored.push({ item, score: totalScore });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((entry) => entry.item);
}

export interface AwesomeBarProps {
  open: boolean;
  onClose: () => void;
  items: readonly AwesomeBarItem[];
  onSelect: (item: AwesomeBarItem) => void;
  lang?: 'ar' | 'en';
  placeholder?: string;
  emptyText?: string;
}

/**
 * Global Ctrl+K / Cmd+K fuzzy command palette supporting routes, quick actions, SKUs, customers, and orders.
 */
export function AwesomeBar(props: AwesomeBarProps): ReactElement | null {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const rankedItems = useMemo(
    () => rankAwesomeBarItems(props.items, query, 12),
    [props.items, query],
  );

  useEffect(() => {
    if (!props.open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    inputRef.current?.focus();
  }, [props.open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!props.open) {
    return null;
  }

  const selectItem = (item: AwesomeBarItem): void => {
    item.onSelect?.();
    props.onSelect(item);
    props.onClose();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      props.onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (rankedItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % rankedItems.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (rankedItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + rankedItems.length) % rankedItems.length);
      }
      return;
    }
    if (event.key === 'Enter') {
      const selected = rankedItems.at(activeIndex);
      if (selected) {
        event.preventDefault();
        selectItem(selected);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-16 backdrop-blur-[1px]"
      onKeyDown={handleKeyDown}
    >
      <div className="fixed inset-0" onClick={props.onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={props.lang === 'en' ? 'Quick Command Bar' : 'شريط الأوامر السريع'}
        className="relative z-10 w-full max-w-xl overflow-hidden rounded-[var(--radius-dialog)] border border-[var(--outline-strong)] bg-[var(--surface-base)] shadow-[var(--elevation-xl)]"
      >
        <div className="flex items-center gap-2 border-b border-[var(--outline-subtle)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              props.placeholder ??
              (props.lang === 'en'
                ? 'Search screen, item, barcode, customer (last 4 digits), or action...'
                : 'ابحث عن شاشة، صنف، باركود، عميل (آخر 4 أرقام)، أو إجراء...')
            }
            aria-label={props.lang === 'en' ? 'Search command palette' : 'بحث في شريط الأوامر السريع'}
            className="w-full bg-transparent text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
          />
          <button
            type="button"
            onClick={props.onClose}
            aria-label={props.lang === 'en' ? 'Close' : 'إغلاق شريط الأوامر'}
            className="rounded-[var(--radius-control)] p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          className="max-h-80 overflow-y-auto p-2"
          role="listbox"
          aria-label={props.lang === 'en' ? 'Search results' : 'نتائج البحث'}
        >
          {rankedItems.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-[var(--ink-muted)]">
              {props.emptyText ?? (props.lang === 'en' ? 'No matching results' : 'لا توجد نتائج مطابقة')}
            </div>
          ) : (
            rankedItems.map((item, idx) => {
              const isSelected = idx === activeIndex;
              const catLabels = props.lang === 'en' ? CATEGORY_LABELS_EN : CATEGORY_LABELS_AR;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectItem(item)}
                  className={`flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] px-3 py-2.5 text-start transition-colors ${
                    isSelected
                      ? 'bg-[var(--surface-hover)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold">{item.title}</span>
                      <Badge tone="neutral">{item.badge ?? catLabels[item.category]}</Badge>
                    </div>
                    {item.subtitle ? (
                      <p className="mt-0.5 truncate text-xs text-[var(--ink-secondary)]">
                        {item.subtitle}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-xs text-[var(--ink-muted)]">
                    {item.shortcut ? (
                      <kbd className="rounded border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
                        {item.shortcut}
                      </kbd>
                    ) : null}
                    {isSelected ? <CornerDownLeft className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-4 py-2 text-[11px] text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1">
            <Command className="h-3 w-3" aria-hidden="true" />
            <span>
              {props.lang === 'en'
                ? 'Arrow keys to navigate, Enter to select'
                : 'تنقّل بالأسهم واضغط Enter للاختيار'}
            </span>
          </span>
          <span>{props.lang === 'en' ? 'Esc to close' : 'Esc للإغلاق'}</span>
        </div>
      </div>
    </div>
  );
}
