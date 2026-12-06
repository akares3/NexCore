import { useState, type FormEvent } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { changeOwnPinApi } from '../lib/api';
import { translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser } from '../lib/types';

export function ChangeDefaultPinModal(props: {
  open: boolean;
  user: AuthUser;
  onPinChanged: () => void;
  onLogout: () => void;
}): JSX.Element | null {
  const { lang, t, tx } = useI18n();
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!props.open) return null;

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmedCurrent = currentPin.trim();
    const trimmedNew = newPin.trim();
    const trimmedConfirm = confirmPin.trim();

    if (!/^\d{4,12}$/.test(trimmedNew)) {
      setError(tx('الرمز الجديد من 4 إلى 12 رقماً', 'New PIN must be 4–12 digits'));
      return;
    }
    if (trimmedNew === '0000') {
      setError(tx('ممنوع استخدام الرمز 0000', 'Default 0000 PIN is forbidden'));
      return;
    }
    if (trimmedNew !== trimmedConfirm) {
      setError(tx('تأكيد الرمز غير متطابق', 'PIN confirmation does not match'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await changeOwnPinApi({
        current_pin: trimmedCurrent,
        new_pin: trimmedNew,
      });
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      props.onPinChanged();
    } catch (err: unknown) {
      setError(translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="change-default-pin-title"
      data-testid="change-default-pin-modal"
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-sm rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-5 shadow-[var(--elevation-lg)]"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]">
            <KeyRound className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2
              id="change-default-pin-title"
              className="text-sm font-bold text-[var(--ink-primary)]"
            >
              {t('changePinTitle')}
            </h2>
            <p className="text-xs text-[var(--ink-muted)]">{props.user.name}</p>
          </div>
        </div>

        <p className="mt-3 text-xs text-[var(--ink-secondary)]">{t('changePinSubtitle')}</p>

        <div className="mt-4 space-y-3">
          <div>
            <label
              htmlFor="default-pin-current"
              className="mb-1 block text-xs font-semibold text-[var(--ink-primary)]"
            >
              {t('currentPinLabel')}
            </label>
            <input
              id="default-pin-current"
              type="password"
              inputMode="numeric"
              value={currentPin}
              onChange={(e) => setCurrentPin(e.target.value)}
              className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-2 font-mono text-sm text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="default-pin-new"
              className="mb-1 block text-xs font-semibold text-[var(--ink-primary)]"
            >
              {t('newPinLabel')}
            </label>
            <input
              id="default-pin-new"
              type="password"
              inputMode="numeric"
              value={newPin}
              onChange={(e) => setNewPin(e.target.value)}
              className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-2 font-mono text-sm text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="default-pin-confirm"
              className="mb-1 block text-xs font-semibold text-[var(--ink-primary)]"
            >
              {t('confirmPinLabel')}
            </label>
            <input
              id="default-pin-confirm"
              type="password"
              inputMode="numeric"
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value)}
              className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-2 font-mono text-sm text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>

        {error ? (
          <p className="mt-3 rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--tone-danger-ink)]">
            {error}
          </p>
        ) : null}

        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={props.onLogout}
            className="inline-flex min-h-[var(--control-height)] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-1.5 text-xs font-semibold text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            <span>{t('logout')}</span>
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[var(--control-height)] items-center justify-center rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-4 py-1.5 text-xs font-bold text-[var(--ink-on-accent)] disabled:opacity-60"
          >
            {submitting ? t('loginVerifying') : t('saveChangesBtn')}
          </button>
        </div>
      </form>
    </div>
  );
}
