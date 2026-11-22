import { useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, Delete, KeyRound, ShieldCheck } from 'lucide-react';
import { Button } from '../components/UiPrimitives';
import { loginWithPin } from '../lib/api';
import { translateErrorAr } from '../lib/format';
import type { AuthUser, PublicLoginInfo } from '../lib/types';

export function LoginScreen(props: {
  loginInfo: PublicLoginInfo;
  onLoginSuccess: (user: AuthUser) => void;
}): JSX.Element {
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
      setError(translateErrorAr(err instanceof Error ? err.message : String(err)));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] p-4 text-[var(--ink-primary)]">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-[var(--radius-dialog)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] shadow-[var(--elevation-xl)] md:grid-cols-12">
        {/* Right Brand Summary Panel (in RTL this sits on the right) */}
        <div className="flex flex-col justify-between border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-7 text-[var(--ink-primary)] md:col-span-5 md:border-b-0 md:border-l">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-card)] bg-[var(--ink-primary)] text-base font-extrabold text-[var(--ink-on-accent)] shadow-[var(--elevation-sm)]">
                NC
              </div>
              <div>
                <div className="text-base font-extrabold text-[var(--ink-primary)]">NexCore ERP</div>
                <div className="text-xs text-[var(--ink-muted)]">منظومة NexSolutions لإدارة الأعمال</div>
              </div>
            </div>

            <h2 className="mt-7 text-xl font-bold leading-snug text-[var(--ink-primary)]">
              {props.loginInfo.organization.name}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
              نظام متكامل لنقاط البيع، المخازن متعددة الفروع، المشتريات والموردين، الضرائب والحسابات العامة — يعمل بالكامل أوفلاين على شبكتك المحلية.
            </p>

            <div className="mt-6 space-y-2.5 text-xs text-[var(--ink-secondary)]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)]" aria-hidden="true" />
                <span>تسميع فوري من الكاشير للمخزن وشجرة الحسابات</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)]" aria-hidden="true" />
                <span>قفل الأسعار ومنع البيع بأقل من التكلفة بدون PIN المدير</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)]" aria-hidden="true" />
                <span>تقفيل وردية أعمى وتصدير Excel ونسخ احتياطي مشفّر</span>
              </div>
            </div>
          </div>

          <div className="mt-8 rounded-[var(--radius-card)] border border-[var(--outline-strong)] bg-[var(--surface-base)] p-3.5 text-xs shadow-[var(--elevation-sm)]">
            <div className="mb-1 flex items-center gap-1.5 font-bold text-[var(--ink-primary)]">
              <ShieldCheck className="h-4 w-4 text-[var(--tone-info-ink)]" aria-hidden="true" />
              <span>
                {props.loginInfo.data_mode === 'demo'
                  ? 'أرقام الدخول السريعة (وضع العرض التجريبي):'
                  : 'وضع الشركة الجديدة (من الصفر):'}
              </span>
            </div>
            {props.loginInfo.data_mode === 'demo' ? (
              <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                <div>كاشير: 1234</div>
                <div>مدير فرع: 9988</div>
                <div>المالك: 0000</div>
                <div>باريستا: 4321</div>
              </div>
            ) : (
              <p className="pt-1 text-[11px] text-[var(--ink-secondary)]">
                أدخل رقم المالك الافتراضي{' '}
                <strong className="text-[var(--ink-primary)] tabular-nums">0000</strong> للبدء
                بتسجيل الفروع والمنتجات.
              </p>
            )}
          </div>
        </div>

        {/* Left PIN Login Form */}
        <div className="p-7 md:col-span-7">
          <div className="mx-auto max-w-sm">
            <div className="mb-5 flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]">
                <KeyRound className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-[var(--ink-primary)]">تسجيل الدخول برقم الـ PIN</h1>
                <p className="text-xs text-[var(--ink-muted)]">
                  اختر الموظف أو اكتب الرقم السري مباشرة للدخول
                </p>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                void handleSubmit(e);
              }}
              className="space-y-4"
            >
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
                  الحساب (اختياري)
                </label>
                <select
                  value={selectedUserId}
                  onChange={(e) => {
                    setSelectedUserId(e.target.value);
                    setError(null);
                  }}
                  className="min-h-[40px] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-medium text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                >
                  <option value="">تعرّف تلقائي من الـ PIN</option>
                  {props.loginInfo.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} — {u.role_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
                  الرقم السري (PIN)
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
                  className="w-full rounded-[var(--radius-card)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-4 py-3 text-center text-2xl font-extrabold tracking-[0.4em] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)] focus:bg-[var(--surface-base)] tabular-nums"
                />
              </div>

              {error ? (
                <div className="rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--tone-danger-ink)]">
                  {error}
                </div>
              ) : null}

              {/* Clean Numeric Keypad */}
              <div className="grid grid-cols-3 gap-2" dir="ltr">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    onClick={() => handleDigit(digit)}
                    className="min-h-[44px] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] py-2.5 text-base font-bold text-[var(--ink-primary)] shadow-[var(--elevation-sm)] transition-colors hover:bg-[var(--surface-hover)] tabular-nums"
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
                  className="min-h-[44px] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] py-2.5 text-xs font-bold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  مسح
                </button>
                <button
                  type="button"
                  onClick={() => handleDigit('0')}
                  className="min-h-[44px] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] py-2.5 text-base font-bold text-[var(--ink-primary)] shadow-[var(--elevation-sm)] transition-colors hover:bg-[var(--surface-hover)] tabular-nums"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => setPin((p) => p.slice(0, -1))}
                  aria-label="حذف رقم"
                  className="flex min-h-[44px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] py-2.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  <Delete className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <Button
                type="submit"
                variant="primary"
                disabled={busy || !pin.trim()}
                loading={busy}
                className="min-h-[44px] w-full text-sm font-bold"
              >
                <span>{busy ? 'جاري التحقق من الهوية...' : 'دخول إلى النظام'}</span>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
