import { useState, type FormEvent } from 'react';
import { CheckCircle2, Delete, Globe, KeyRound, ShieldCheck } from 'lucide-react';
import { Button } from '../components/UiPrimitives';
import { loginWithPin } from '../lib/api';
import { translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser, PublicLoginInfo } from '../lib/types';

export function LoginScreen(props: {
  loginInfo: PublicLoginInfo;
  onLoginSuccess: (user: AuthUser) => void;
}): JSX.Element {
  const { lang, setLang, t } = useI18n();
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [pin, setPin] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const handleDigit = (d: string): void => {
    setError(null);
    setPin((prev) => (prev.length < 8 ? prev + d : prev));
  };

  const handleSubmit = async (e?: FormEvent): Promise<void> => {
    if (e) e.preventDefault();
    if (!pin.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const user = await loginWithPin({
        pinCode: pin.trim(),
        userId: selectedUserId || undefined,
        branchId: props.loginInfo.active_branch_id,
      });
      props.onLoginSuccess(user);
    } catch (err: unknown) {
      setError(translateError(err instanceof Error ? err.message : String(err), lang));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const isDark =
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'dark';

  return (
    <div
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="relative flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] p-4 text-[var(--ink-primary)]"
    >
      {/* Corner AR / EN Language Toggle */}
      <button
        type="button"
        onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
        aria-label={t('language')}
        className="fixed right-4 top-4 inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-secondary)] shadow-[var(--elevation-sm)] hover:border-[var(--outline-strong)] hover:text-[var(--ink-primary)]"
      >
        <Globe className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
        <span>{lang === 'ar' ? 'English' : 'العربية'}</span>
      </button>

      <div className="grid w-full max-w-3xl overflow-hidden rounded-[var(--radius-dialog)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] shadow-[var(--elevation-lg)] md:grid-cols-12">
        {/* Brand Panel */}
        <div className="flex flex-col justify-between border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-6 text-[var(--ink-primary)] md:col-span-5 md:border-b-0 md:border-e">
          <div>
            <div className="flex items-center gap-3">
              <img
                src={isDark ? '/brand/nc-logo-light.png' : '/brand/nc-logo-dark.png'}
                alt="NexCore"
                className="h-10 w-auto max-w-[170px] object-contain"
              />
            </div>

            <h2 className="mt-6 text-lg font-bold leading-snug text-[var(--ink-primary)]">
              {props.loginInfo.organization.name}
            </h2>

            <div className="mt-5 space-y-2.5 text-xs text-[var(--ink-secondary)]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--tone-success-ink)]" strokeWidth={1.75} aria-hidden="true" />
                <span>{t('loginFeatureOffline')}</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--tone-success-ink)]" strokeWidth={1.75} aria-hidden="true" />
                <span>{t('loginFeatureLedger')}</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--tone-success-ink)]" strokeWidth={1.75} aria-hidden="true" />
                <span>{t('loginFeatureSecurity')}</span>
              </div>
            </div>
          </div>

          <div className="mt-7 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-3 text-xs">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.5} aria-hidden="true" />
              <span>
                {props.loginInfo.data_mode === 'demo'
                  ? t('loginDemoPinsTitle')
                  : t('loginBlankPinTitle')}
              </span>
            </div>
            {props.loginInfo.data_mode === 'demo' ? (
              <div className="grid grid-cols-2 gap-1 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                <div>{t('loginRoleCashier')}: 1234</div>
                <div>{t('loginRoleManager')}: 9988</div>
                <div>{t('loginRoleOwner')}: 0000</div>
                <div>{t('loginRoleBarista')}: 4321</div>
              </div>
            ) : (
              <div className="text-xs font-bold text-[var(--ink-primary)] tabular-nums">0000</div>
            )}
          </div>
        </div>

        {/* PIN Login Panel */}
        <div className="p-6 md:col-span-7">
          <div className="mx-auto max-w-xs">
            <div className="mb-5 flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]">
                <KeyRound className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-base font-bold text-[var(--ink-primary)]">{t('loginTitle')}</h1>
                <p className="text-xs text-[var(--ink-muted)]">{t('loginSubtitle')}</p>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                void handleSubmit(e);
              }}
              className="space-y-3.5"
            >
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t('loginUserLabel')}
                </label>
                <select
                  value={selectedUserId}
                  onChange={(e) => {
                    setSelectedUserId(e.target.value);
                    setError(null);
                  }}
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-medium text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                >
                  <option value="">{t('loginAutoDetect')}</option>
                  {props.loginInfo.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} — {u.role_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t('loginPinLabel')}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value);
                    setError(null);
                  }}
                  placeholder="••••"
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-4 py-2.5 text-center text-2xl font-bold tracking-[0.4em] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)] focus:bg-[var(--surface-base)] tabular-nums"
                />
              </div>

              {error ? (
                <div className="rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs font-semibold text-[var(--tone-danger-ink)]">
                  {error}
                </div>
              ) : null}

              <div className="grid grid-cols-3 gap-1.5" dir="ltr">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    onClick={() => handleDigit(digit)}
                    className="h-11 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] text-base font-bold text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-subtle)] tabular-nums"
                  >
                    {digit}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setPin('');
                    setError(null);
                  }}
                  className="h-11 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  {t('loginClear')}
                </button>
                <button
                  type="button"
                  onClick={() => handleDigit('0')}
                  className="h-11 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] text-base font-bold text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-subtle)] tabular-nums"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => setPin((p) => p.slice(0, -1))}
                  aria-label={t('delete')}
                  className="flex h-11 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  <Delete className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>

              <Button
                type="submit"
                variant="primary"
                disabled={busy || !pin.trim()}
                loading={busy}
                className="h-10 w-full text-sm font-semibold"
              >
                {busy ? t('loginVerifying') : t('loginSubmit')}
              </Button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
