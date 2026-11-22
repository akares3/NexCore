import type { ReactElement } from 'react';
import { Link2 } from 'lucide-react';
import type { BadgeTone } from './Badge.js';

export interface DocumentConnection {
  type: string;
  id: string;
  label_ar: string;
  route: string;
  badge?: string | number;
  tone?: BadgeTone;
}

export interface ConnectionsBarProps {
  connections: readonly DocumentConnection[];
  title?: string;
  onNavigate: (connection: DocumentConnection) => void;
  emptyText?: string;
  className?: string;
}

const PILL_TONE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]',
  success:
    'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)] hover:opacity-90',
  warning:
    'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)] hover:opacity-90',
  danger:
    'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] hover:opacity-90',
  info:
    'border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)] hover:opacity-90',
};

/**
 * ERPNext-inspired Document Connections pill bar linking Orders, Stock Movements,
 * Journal Entries, Customers, Suppliers, and Shifts.
 */
export function ConnectionsBar(props: ConnectionsBarProps): ReactElement {
  return (
    <div
      className={`rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 ${props.className ?? ''}`}
    >
      <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[var(--ink-secondary)]">
        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{props.title ?? 'السجلات المرتبطة'}</span>
      </div>
      {props.connections.length === 0 ? (
        <p className="text-xs text-[var(--ink-muted)]">
          {props.emptyText ?? 'لا توجد سجلات مرتبطة متاحة لهذا المستند.'}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {props.connections.map((conn) => {
            const toneClass = PILL_TONE_CLASSES[conn.tone ?? 'neutral'];
            return (
              <button
                key={`${conn.type}:${conn.id}`}
                type="button"
                onClick={() => props.onNavigate(conn)}
                className={`inline-flex min-h-[30px] items-center gap-2 rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-semibold transition-colors ${toneClass}`}
              >
                <span>{conn.label_ar}</span>
                {conn.badge !== undefined ? (
                  <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-[11px] tabular-nums">
                    {conn.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
