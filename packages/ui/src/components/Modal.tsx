import { useId, useRef, type ReactElement, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useDialogFocusTrap } from './focusTrap.js';

export interface ModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  maxWidth?: string;
  footer?: ReactNode;
  autoFocusInput?: boolean;
}

/**
 * Accessible centered modal dialog with keyboard focus trap and Escape dismissal.
 */
export function Modal(props: ModalProps): ReactElement | null {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);

  useDialogFocusTrap({
    open: props.open,
    containerRef,
    onClose: props.onClose,
    autoFocusInput: props.autoFocusInput,
  });

  if (!props.open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={props.onClose} aria-hidden="true" />
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`relative z-10 w-full ${props.maxWidth ?? 'max-w-md'} rounded-[var(--radius-dialog)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] shadow-[var(--elevation-xl)] focus:outline-none`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--outline-subtle)] px-5 py-4">
          <div>
            <h3 id={titleId} className="text-base font-bold text-[var(--ink-primary)]">
              {props.title}
            </h3>
            {props.subtitle ? (
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{props.subtitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            data-dialog-close="true"
            onClick={props.onClose}
            aria-label="إغلاق"
            className="rounded-[var(--radius-control)] p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <div className="max-h-[80vh] overflow-y-auto px-5 py-4">{props.children}</div>
        {props.footer ? (
          <div className="border-t border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-5 py-3.5 rounded-b-[var(--radius-dialog)]">
            {props.footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
