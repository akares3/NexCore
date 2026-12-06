import { useState, type FormEvent } from 'react';
import { Lock, LogOut } from 'lucide-react';
import { loginWithPin } from '../lib/api';
import { translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser } from '../lib/types';

export function AutoLockModal(props: {
  open: boolean;
  user: AuthUser;
  branchId: string;
  onUnlocked: (unlockedUser: AuthUser) => void;
  onLogout: () => void;
}): JSX.Element | null {
  const { lang, t, tx } = useI18n();
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!props.open) return null;

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const cleaned = pin.trim();
    if (!cleaned) {
      setError(tx('أدخل رمز PIN', 'Enter PIN'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const unlocked = await loginWithPin({
        pinCode: cleaned,
        branchId: props.branchId,
      });
      setPin('');
      props.onUnlocked(unlocked);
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
      aria-labelledby="auto-lock-title"
      data-testid="auto-lock-modal"
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-sm rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-5 shadow-[var(--elevation-lg)]"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]">
            <Lock className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 id="auto-lock-title" className="text-sm font-bold text-[var(--ink-primary)]">
              {t('lockScreenTitle')}
            </h2>
            <p className="text-xs text-[var(--ink-muted)]">{props.user.name}</p>
          </div>
        </div>

        <p className="mt-3 text-xs text-[var(--ink-secondary)]">{t('lockScreenSubtitle')}</p>

        <div className="mt-4">
          <label
            htmlFor="auto-lock-pin"
            className="mb-1.5 block text-xs font-semibold text-[var(--ink-primary)]"
          >
            {t('loginPinLabel')}
          </label>
          <input
            id="auto-lock-pin"
            type="password"
            inputMode="numeric"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-2 text-center font-mono text-base tracking-[0.25em] text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
          />
        </div>

        {error ? (
          <p className="mt-2.5 rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--tone-danger-ink)]">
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
            {submitting ? t('loginVerifying') : t('unlockScreenBtn')}
          </button>
        </div>
      </form>
    </div>
  );
}
