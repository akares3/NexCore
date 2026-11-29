import { useId, useRef, type ReactElement, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useDialogFocusTrap } from './focusTrap.js';

export interface DrawerProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  autoFocusInput?: boolean;
}

/**
 * Accessible slide-over side drawer with keyboard focus trap and Escape dismissal.
 */
export function Drawer(props: DrawerProps): ReactElement | null {
  const titleId = useId();
  const containerRef = useRef<HTMLElement | null>(null);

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
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={props.onClose} aria-hidden="true" />
      <aside
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`relative z-10 flex h-full w-full flex-col border-r border-[var(--outline-subtle)] bg-[var(--surface-base)] shadow-[var(--elevation-xl)] focus:outline-none ${
          props.wide ? 'max-w-2xl' : 'max-w-lg'
        }`}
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
        <div className="flex-1 overflow-y-auto px-5 py-4">{props.children}</div>
        {props.footer ? (
          <div className="border-t border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-5 py-3.5">
            {props.footer}
          </div>
        ) : null}
      </aside>
    </div>
  );
}
