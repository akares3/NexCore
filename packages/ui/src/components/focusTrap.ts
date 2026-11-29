import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const EDITABLE_INPUT_SELECTOR = [
  'input:not([disabled]):not([type="hidden"]):not([readonly]):not([data-no-autofocus="true"])',
  'select:not([disabled]):not([data-no-autofocus="true"])',
  'textarea:not([disabled]):not([readonly]):not([data-no-autofocus="true"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  return Array.from(nodes).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
  );
}

/**
 * Selects the intentional first focus target inside a dialog container:
 * 1. Explicit `[autofocus]` element (unless disabled/hidden)
 * 2. First editable input/select/textarea (when `autoFocusInput` is true)
 * 3. First focusable element that is NOT the dialog close button (`data-dialog-close="true"`)
 * 4. Fallback to the dialog container itself.
 */
export function selectInitialFocusTarget(
  container: HTMLElement,
  autoFocusInput = true,
): HTMLElement {
  if (autoFocusInput) {
    const explicit = container.querySelector<HTMLElement>(
      '[autofocus]:not([disabled]):not([type="hidden"])',
    );
    if (explicit && explicit.getAttribute('aria-hidden') !== 'true') {
      return explicit;
    }

    const inputs = Array.from(container.querySelectorAll<HTMLElement>(EDITABLE_INPUT_SELECTOR)).filter(
      (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
    );
    const firstInput = inputs.at(0);
    if (firstInput) {
      return firstInput;
    }
  }

  const focusables = getFocusableElements(container);
  const nonClose = focusables.find((el) => el.getAttribute('data-dialog-close') !== 'true');
  return nonClose ?? focusables.at(0) ?? container;
}

/**
 * Traps Tab/Shift+Tab keyboard focus inside an open dialog container, handles Escape dismissal,
 * runs initial focus ONCE on open (never stealing focus during typing), and restores focus on close.
 */
export function useDialogFocusTrap(options: {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  autoFocusInput?: boolean;
}): void {
  const { open, containerRef, onClose, autoFocusInput = true } = options;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return;
    }

    const previousActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;

    if (container && !container.contains(document.activeElement)) {
      const target = selectInitialFocusTarget(container, autoFocusInput);
      target.focus();
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab' || !container) {
        return;
      }

      const focusables = getFocusableElements(container);
      const first = focusables.at(0);
      const last = focusables.at(-1);

      if (!first || !last) {
        event.preventDefault();
        container.focus();
        return;
      }

      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previousActive && typeof previousActive.focus === 'function') {
        previousActive.focus();
      }
    };
  }, [open, containerRef, autoFocusInput]);
}
