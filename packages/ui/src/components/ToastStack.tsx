import type { ReactElement } from 'react';
import { X } from 'lucide-react';

export interface ToastMessage {
  id: number;
  kind: 'success' | 'error' | 'info';
  text: string;
}

export interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

const TOAST_STYLES: Record<ToastMessage['kind'], string> = {
  success:
    'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
  error:
    'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]',
  info:
    'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-primary)]',
};

/**
 * Floating notification stack anchored safely above print-hidden areas.
 */
export function ToastStack(props: ToastStackProps): ReactElement | null {
  if (props.toasts.length === 0) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed bottom-4 left-4 z-[60] flex max-w-sm flex-col gap-2"
    >
      {props.toasts.map((toast) => (
        <div
          key={toast.id}
          className={`flex items-start justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-3 text-sm font-medium shadow-[var(--elevation-lg)] ${TOAST_STYLES[toast.kind]}`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => props.onDismiss(toast.id)}
            aria-label="إغلاق التنبيه"
            className="shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
