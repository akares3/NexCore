import { useEffect, useState, type FormEvent } from 'react';
import { Clock, EyeOff, Lock, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { Badge, Card, PageHeader } from '../components/UiPrimitives';
import { apiGet, callKernelAction } from '../lib/api';
import {
  formatDateTime,
  formatEgp,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import type { AuthUser, BootstrapData, ShiftRecord } from '../lib/types';

const EGP_DENOMINATIONS: readonly { label: string; piasters: number }[] = [
  { label: '200 ج.م', piasters: 20000 },
  { label: '100 ج.م', piasters: 10000 },
  { label: '50 ج.م', piasters: 5000 },
  { label: '20 ج.م', piasters: 2000 },
  { label: '10 ج.م', piasters: 1000 },
  { label: '5 ج.م', piasters: 500 },
  { label: '1 ج.م', piasters: 100 },
];

export function ShiftsPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [shifts, setShifts] = useState<ShiftRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  // Open shift form
  const [openingFloatEgp, setOpeningFloatEgp] = useState<string>('200');
  const [openBusy, setOpenBusy] = useState<boolean>(false);

  // Blind close denomination counts
  const [denomCounts, setDenomCounts] = useState<Record<number, number>>({
    20000: 0,
    10000: 0,
    5000: 0,
    2000: 0,
    1000: 0,
    500: 0,
    100: 0,
  });
  const [manualCashOverride, setManualCashOverride] = useState<string>('');
  const [countedCardEgp, setCountedCardEgp] = useState<string>('');
  const [countedWalletEgp, setCountedWalletEgp] = useState<string>('');
  const [countedInstapayEgp, setCountedInstapayEgp] = useState<string>('');
  const [closeBusy, setCloseBusy] = useState<boolean>(false);

  // Discrepancy resolve PIN modal
  const [resolveShift, setResolveShift] = useState<ShiftRecord | null>(null);
  const [resolveChoice, setResolveChoice] = useState<
    'write_off_to_shop' | 'charge_to_cashier' | 'recount_requested'
  >('write_off_to_shop');

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeBranch = props.bootstrap.branches.find((b) => b.id === activeBranchId);
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const loadShifts = async (): Promise<void> => {
    setLoading(true);
    try {
      const res = await apiGet<{ ok: boolean; error?: string; shifts: ShiftRecord[] }>(
        `/api/shifts?branch_id=${encodeURIComponent(activeBranchId)}`,
      );
      setShifts(res.shifts);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadShifts();
  }, [activeBranchId]);

  const openShift = props.bootstrap.open_shift;
  const denomTotalPiasters = EGP_DENOMINATIONS.reduce(
    (sum, d) => sum + d.piasters * (denomCounts[d.piasters] ?? 0),
    0,
  );
  const countedCashPiasters =
    manualCashOverride.trim() !== ''
      ? parseEgpToPiasters(manualCashOverride)
      : denomTotalPiasters;

  const handleOpenShift = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!activeBranch) return;
    setOpenBusy(true);
    try {
      await callKernelAction({
        action: 'pos.shift.open',
        payload: {
          branch_id: activeBranchId,
          device_id: activeDeviceId,
          cashier_user_id: props.user.id,
          tax_policy_id: activeBranch.tax_policy_id,
          opening_float_piasters: parseEgpToPiasters(openingFloatEgp),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', 'تم فتح وردية الكاشير بنجاح.');
      await Promise.all([loadShifts(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setOpenBusy(false);
    }
  };

  const handleCloseBlind = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!openShift) return;
    setCloseBusy(true);
    try {
      const denomList = EGP_DENOMINATIONS.map((d) => ({
        denomination_piasters: d.piasters,
        count: denomCounts[d.piasters] ?? 0,
        movement: 'in',
      }));
      const res = await callKernelAction<{
        status: 'closed' | 'pending_manager_approval';
        variance_cash_piasters: number;
      }>({
        action: 'pos.shift.closeBlind',
        payload: {
          shift_id: openShift.id,
          counted_cash_piasters: countedCashPiasters,
          counted_denominations_json: JSON.stringify(denomList),
          counted_card_piasters:
            countedCardEgp.trim() !== '' ? parseEgpToPiasters(countedCardEgp) : undefined,
          counted_wallet_piasters:
            countedWalletEgp.trim() !== '' ? parseEgpToPiasters(countedWalletEgp) : undefined,
          counted_instapay_piasters:
            countedInstapayEgp.trim() !== '' ? parseEgpToPiasters(countedInstapayEgp) : undefined,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });

      if (res.status === 'pending_manager_approval') {
        props.notify(
          'info',
          `تم إغلاق الجرد بفارق ${formatEgp(res.variance_cash_piasters)} — الوردية بانتظار اعتماد المدير.`,
        );
      } else {
        props.notify('success', 'تم تقفيل الوردية بنجاح ومطابقة الأرصدة.');
      }
      setManualCashOverride('');
      setCountedCardEgp('');
      setCountedWalletEgp('');
      setCountedInstapayEgp('');
      await Promise.all([loadShifts(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCloseBusy(false);
    }
  };

  const handleResolveDiscrepancy = async (approval: ManagerPinApproval): Promise<void> => {
    if (!resolveShift) return;
    try {
      await callKernelAction({
        action: 'pos.shift.resolveDiscrepancy',
        payload: {
          shift_id: resolveShift.id,
          resolution: resolveChoice,
          approver_user_id: approval.approverUserId,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
        overrideByUserId: approval.approverUserId,
        managerPin: approval.pin,
        reason: approval.reason,
      });
      setResolveShift(null);
      props.notify('success', 'تم اعتماد تسوية فرق الوردية وترحيل القيد بنجاح.');
      await Promise.all([loadShifts(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="إدارة الورديات والتقفيل الأعمى"
        subtitle="النظام يخفي المتوقع بالدرج عن الكاشير أثناء الجرد ثم يكشف الفروق تلقائياً بعد الإغلاق"
        actions={
          <button
            type="button"
            onClick={() => void loadShifts()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
        }
      />

      {!openShift ? (
        <Card className="p-6">
          <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                <Clock className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">لا توجد وردية مفتوحة حالياً</h3>
                <p className="text-xs text-slate-500">
                  سجّل عهدة البداية بالدرج وافتح وردية جديدة لتتمكن من استخدام الكاشير.
                </p>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                void handleOpenShift(e);
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <label className="text-xs font-semibold text-slate-700">عهدة البداية (ج.م):</label>
              <input
                type="number"
                min="0"
                step="1"
                value={openingFloatEgp}
                onChange={(e) => setOpeningFloatEgp(e.target.value)}
                className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              />
              <button
                type="submit"
                disabled={openBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{openBusy ? 'جاري الفتح...' : 'فتح الوردية'}</span>
              </button>
            </form>
          </div>
        </Card>
      ) : (
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <Badge tone="success">وردية مفتوحة الآن</Badge>
                <span className="text-sm font-bold text-slate-900">{openShift.cashier_name}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                بدأت في {formatDateTime(openShift.opened_at)} · عهدة البداية:{' '}
                <strong className="tabular-nums">
                  {formatEgp(openShift.opening_float_piasters)}
                </strong>
              </p>
            </div>
            <div className="flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700">
              <EyeOff className="h-3.5 w-3.5 text-indigo-600" />
              <span>التقفيل الأعمى نشط — الرصيد المتوقع مخفي لحين الإغلاق</span>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              void handleCloseBlind(e);
            }}
            className="grid gap-6 lg:grid-cols-12"
          >
            <div className="space-y-3 lg:col-span-7">
              <h4 className="text-xs font-bold text-slate-800">عدّ الفئات النقدية داخل الدرج</h4>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {EGP_DENOMINATIONS.map((d) => (
                  <div
                    key={d.piasters}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-2.5"
                  >
                    <div className="mb-1 text-xs font-bold text-slate-700 tabular-nums">
                      فئة {d.label}
                    </div>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={denomCounts[d.piasters] ?? 0}
                      onChange={(e) => {
                        const n = Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0);
                        setDenomCounts((prev) => ({ ...prev, [d.piasters]: n }));
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-center text-sm font-bold tabular-nums outline-none focus:border-indigo-500"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-3.5 rounded-xl border border-slate-200 bg-slate-50 p-4 lg:col-span-5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-600">مجموع الفئات المعدودة:</span>
                <span className="text-base font-extrabold text-indigo-700 tabular-nums">
                  {formatEgp(countedCashPiasters)}
                </span>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  أو إدخال إجمالي الكاش المعدود يدوياً (ج.م)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={manualCashOverride}
                  onChange={(e) => setManualCashOverride(e.target.value)}
                  placeholder={(denomTotalPiasters / 100).toFixed(2)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold tabular-nums"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    Z-Report فيزا
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="تلقائي"
                    value={countedCardEgp}
                    onChange={(e) => setCountedCardEgp(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    محافظ
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="تلقائي"
                    value={countedWalletEgp}
                    onChange={(e) => setCountedWalletEgp(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    إنستاباي
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="تلقائي"
                    value={countedInstapayEgp}
                    onChange={(e) => setCountedInstapayEgp(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={closeBusy}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>{closeBusy ? 'جاري التقفيل والمطابقة...' : 'تقفيل الوردية الأعمى الآن'}</span>
              </button>
            </div>
          </form>
        </Card>
      )}

      {/* Closed Shifts Audit Table */}
      <Card className="overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="text-sm font-bold text-slate-900">سجل الورديات السابقة وفروق الجرد</h3>
        </div>
        {shifts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">لا توجد ورديات مسجلة بعد.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">الكاشير</th>
                  <th className="px-4 py-3 font-semibold">وقت الفتح</th>
                  <th className="px-4 py-3 font-semibold">العهدة</th>
                  <th className="px-4 py-3 font-semibold">المعدود (كاش)</th>
                  <th className="px-4 py-3 font-semibold">المتوقع (كاش)</th>
                  <th className="px-4 py-3 font-semibold">الفرق</th>
                  <th className="px-4 py-3 font-semibold">الحالة / الإجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shifts.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-bold text-slate-900">{s.cashier_name}</td>
                    <td className="px-4 py-3 text-slate-600">{formatDateTime(s.opened_at)}</td>
                    <td className="px-4 py-3 tabular-nums">{formatEgp(s.opening_float_piasters)}</td>
                    <td className="px-4 py-3 font-semibold tabular-nums">
                      {s.status === 'open' ? 'قيد الجرد' : formatEgp(s.counted_cash_piasters)}
                    </td>
                    <td className="px-4 py-3 text-slate-600 tabular-nums">
                      {s.status === 'open' ? 'مخفي (أعمى)' : formatEgp(s.expected_cash_piasters)}
                    </td>
                    <td className="px-4 py-3 font-bold tabular-nums">
                      {s.status === 'open' ? (
                        '—'
                      ) : (
                        <span
                          className={
                            (s.variance_cash_piasters ?? 0) === 0
                              ? 'text-emerald-600'
                              : 'text-rose-600'
                          }
                        >
                          {formatEgp(s.variance_cash_piasters)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {s.status === 'open' ? (
                        <Badge tone="info">مفتوحة</Badge>
                      ) : s.status === 'pending_manager_approval' ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone="warning">بانتظار اعتماد المدير</Badge>
                          <button
                            type="button"
                            onClick={() => setResolveShift(s)}
                            className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-amber-700"
                          >
                            <ShieldAlert className="h-3 w-3" />
                            <span>اعتماد التسوية</span>
                          </button>
                        </div>
                      ) : (
                        <Badge tone="success">مغلقة ومطابقة</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Discrepancy Resolution PIN Modal */}
      <ManagerPinModal
        open={resolveShift !== null}
        title="اعتماد تسوية فرق جرد الوردية"
        description={`الفرق بالدرج: ${formatEgp(resolveShift?.variance_cash_piasters)}. اختر طريقة المعالجة المحاسبية ثم أدخل الـ PIN للمتابعة.`}
        users={props.bootstrap.users}
        defaultReason="اعتماد تسوية فرق الوردية"
        extraContent={
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              قرار التسوية المحاسبية
            </label>
            <select
              value={resolveChoice}
              onChange={(e) =>
                setResolveChoice(
                  e.target.value as 'write_off_to_shop' | 'charge_to_cashier' | 'recount_requested',
                )
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
            >
              <option value="write_off_to_shop">إقفال وتحميل على حساب المحل</option>
              <option value="charge_to_cashier">تسجيل العجز ذمة على الكاشير</option>
              <option value="recount_requested">طلب إعادة العد</option>
            </select>
          </div>
        }
        onCancel={() => setResolveShift(null)}
        onConfirm={handleResolveDiscrepancy}
      />
    </div>
  );
}
