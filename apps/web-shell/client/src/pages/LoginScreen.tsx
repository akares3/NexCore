import { useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, Delete, KeyRound, ShieldCheck } from 'lucide-react';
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
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl md:grid-cols-12">
        {/* Right Brand Summary Panel (in RTL this sits on the right) */}
        <div className="flex flex-col justify-between bg-slate-900 p-7 text-white md:col-span-5">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-base font-extrabold text-white">
                NC
              </div>
              <div>
                <div className="text-base font-extrabold">NexCore ERP</div>
                <div className="text-xs text-slate-400">منظومة NexSolutions لإدارة الأعمال</div>
              </div>
            </div>

            <h2 className="mt-7 text-xl font-bold leading-snug text-white">
              {props.loginInfo.organization.name}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              نظام متكامل لنقاط البيع، المخازن متعددة الفروع، المشتريات والموردين، الضرائب والحسابات العامة — يعمل بالكامل أوفلاين على شبكتك المحلية.
            </p>

            <div className="mt-6 space-y-2.5 text-xs text-slate-200">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>تسميع فوري من الكاشير للمخزن وشجرة الحسابات</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>قفل الأسعار ومنع البيع بأقل من التكلفة بدون PIN المدير</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>تقفيل وردية أعمى وتصدير Excel ونسخ احتياطي مشفّر</span>
              </div>
            </div>
          </div>

          <div className="mt-8 rounded-xl border border-slate-700/80 bg-slate-800/70 p-3.5 text-xs">
            <div className="mb-1 flex items-center gap-1.5 font-bold text-slate-100">
              <ShieldCheck className="h-4 w-4 text-indigo-400" />
              <span>
                {props.loginInfo.data_mode === 'demo'
                  ? 'أرقام الدخول السريعة (وضع العرض التجريبي):'
                  : 'وضع الشركة الجديدة (من الصفر):'}
              </span>
            </div>
            {props.loginInfo.data_mode === 'demo' ? (
              <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px] text-slate-300 tabular-nums">
                <div>كاشير: 1234</div>
                <div>مدير فرع: 9988</div>
                <div>المالك: 0000</div>
                <div>باريستا: 4321</div>
              </div>
            ) : (
              <p className="pt-1 text-[11px] text-slate-300">
                أدخل رقم المالك الافتراضي <strong className="text-white tabular-nums">0000</strong> للبدء بتسجيل الفروع والمنتجات.
              </p>
            )}
          </div>
        </div>

        {/* Left PIN Login Form */}
        <div className="p-7 md:col-span-7">
          <div className="mx-auto max-w-sm">
            <div className="mb-5 flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-slate-900">تسجيل الدخول برقم الـ PIN</h1>
                <p className="text-xs text-slate-500">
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
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  الحساب (اختياري)
                </label>
                <select
                  value={selectedUserId}
                  onChange={(e) => {
                    setSelectedUserId(e.target.value);
                    setError(null);
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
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
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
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
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-center text-2xl font-extrabold tracking-[0.4em] text-slate-900 outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-100 tabular-nums"
                />
              </div>

              {error ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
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
                    className="rounded-xl border border-slate-200 bg-white py-3 text-base font-bold text-slate-800 shadow-sm transition-colors hover:bg-slate-50 active:bg-slate-100 tabular-nums"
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
                  className="rounded-xl border border-slate-200 bg-slate-50 py-3 text-xs font-bold text-slate-600 hover:bg-slate-100"
                >
                  مسح
                </button>
                <button
                  type="button"
                  onClick={() => handleDigit('0')}
                  className="rounded-xl border border-slate-200 bg-white py-3 text-base font-bold text-slate-800 shadow-sm transition-colors hover:bg-slate-50 active:bg-slate-100 tabular-nums"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => setPin((p) => p.slice(0, -1))}
                  aria-label="حذف رقم"
                  className="flex items-center justify-center rounded-xl border border-slate-200 bg-slate-50 py-3 text-slate-600 hover:bg-slate-100"
                >
                  <Delete className="h-4 w-4" />
                </button>
              </div>

              <button
                type="submit"
                disabled={busy || !pin.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-50"
              >
                <span>{busy ? 'جاري التحقق من الهوية...' : 'دخول إلى النظام'}</span>
                <ArrowLeft className="h-4 w-4" />
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
