import { useEffect, useState, type FormEvent } from 'react';
import { Clock, EyeOff, Lock, Play, Printer, RefreshCw, ShieldAlert } from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { PrintPortal, type PrintJobSpec } from '../components/PrintPortal';
import {
  Badge,
  Button,
  Card,
  DataTable,
  PageHeader,
  type DataTableColumn,
} from '../components/UiPrimitives';
import { apiGet, callKernelAction } from '../lib/api';
import {
  formatDateTime,
  formatEgp,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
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
  const { t, tx } = useI18n();
  const [shifts, setShifts] = useState<ShiftRecord[]>([]);
  const [printJob, setPrintJob] = useState<PrintJobSpec | null>(null);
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

  const shiftColumns: DataTableColumn<ShiftRecord>[] = [
    {
      key: 'cashier_name',
      header: 'الكاشير',
      sortable: true,
      sortValue: (s) => s.cashier_name,
      render: (s) => <span className="font-bold text-[var(--ink-primary)]">{s.cashier_name}</span>,
    },
    {
      key: 'opened_at',
      header: 'وقت الفتح',
      sortable: true,
      sortValue: (s) => s.opened_at,
      render: (s) => <span className="text-[var(--ink-secondary)]">{formatDateTime(s.opened_at)}</span>,
    },
    {
      key: 'opening_float_piasters',
      header: 'العهدة',
      numeric: true,
      render: (s) => <span>{formatEgp(s.opening_float_piasters)}</span>,
    },
    {
      key: 'counted_cash_piasters',
      header: 'المعدود (كاش)',
      numeric: true,
      render: (s) => (
        <span className="font-semibold">
          {s.status === 'open' ? 'قيد الجرد' : formatEgp(s.counted_cash_piasters)}
        </span>
      ),
    },
    {
      key: 'expected_cash_piasters',
      header: 'المتوقع (كاش)',
      numeric: true,
      render: (s) => (
        <span className="text-[var(--ink-secondary)]">
          {s.status === 'open' ? 'مخفي (أعمى)' : formatEgp(s.expected_cash_piasters)}
        </span>
      ),
    },
    {
      key: 'variance',
      header: 'الفرق',
      numeric: true,
      render: (s) =>
        s.status === 'open' ? (
          <span>—</span>
        ) : (
          <span
            className={`font-bold ${
              (s.variance_cash_piasters ?? 0) === 0
                ? 'text-[var(--tone-success-ink)]'
                : 'text-[var(--tone-danger-ink)]'
            }`}
          >
            {formatEgp(s.variance_cash_piasters)}
          </span>
        ),
    },
    {
      key: 'status',
      header: 'الحالة / الإجراء',
      render: (s) =>
        s.status === 'open' ? (
          <Badge tone="info">مفتوحة</Badge>
        ) : s.status === 'pending_manager_approval' ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="warning">بانتظار اعتماد المدير</Badge>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setResolveShift(s)}
              icon={<ShieldAlert className="h-3 w-3" aria-hidden="true" />}
            >
              اعتماد التسوية
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="success">{tx('مغلقة', 'Closed')}</Badge>
            {props.user.role_code !== 'cashier' ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const branchName =
                    props.bootstrap.branches.find((b) => b.id === s.branch_id)?.name ?? '';
                  setPrintJob({
                    templateId: 'thermal_80_daily_close',
                    dailyClose: {
                      shift_id: s.id,
                      branch_name: branchName,
                      cashier_name: s.cashier_name,
                      opened_at: s.opened_at,
                      closed_at: s.closed_at,
                      opening_float_piasters: s.opening_float_piasters,
                      orders_count: s.orders_count,
                      sales_total_piasters: s.sales_total_piasters ?? 0,
                      counted_cash_piasters: s.counted_cash_piasters,
                      counted_card_piasters: s.counted_card_piasters,
                      counted_wallet_piasters: s.counted_wallet_piasters,
                      counted_instapay_piasters: s.counted_instapay_piasters,
                      expected_cash_piasters: s.expected_cash_piasters,
                      variance_cash_piasters: s.variance_cash_piasters,
                      discrepancy_resolution: s.discrepancy_resolution,
                    },
                  });
                }}
                icon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {t('printDailyClose')}
              </Button>
            ) : null}
          </div>
        ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('shiftsTitle')}
        subtitle={tx(
          'الرصيد المتوقع مخفي أثناء الجرد ويُكشف تلقائياً بعد الإغلاق',
          'Expected cash is hidden during blind count and revealed upon close',
        )}
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadShifts()}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
          >
            {t('refresh')}
          </Button>
        }
      />

      {!openShift ? (
        <Card className="p-6">
          <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-card)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]">
                <Clock className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[var(--ink-primary)]">
                  لا توجد وردية مفتوحة حالياً
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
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
              <label className="text-xs font-semibold text-[var(--ink-secondary)]">
                عهدة البداية (ج.م):
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={openingFloatEgp}
                onChange={(e) => setOpeningFloatEgp(e.target.value)}
                className="min-h-[var(--control-height)] w-28 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-bold text-[var(--ink-primary)] tabular-nums"
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={openBusy}
                loading={openBusy}
                icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {openBusy ? 'جاري الفتح...' : 'فتح الوردية'}
              </Button>
            </form>
          </div>
        </Card>
      ) : (
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--outline-subtle)] pb-4">
            <div>
              <div className="flex items-center gap-2">
                <Badge tone="success">وردية مفتوحة الآن</Badge>
                <span className="text-sm font-bold text-[var(--ink-primary)]">
                  {openShift.cashier_name}
                </span>
              </div>
              <p className="mt-1 text-xs text-[var(--ink-muted)]">
                بدأت في {formatDateTime(openShift.opened_at)} · عهدة البداية:{' '}
                <strong className="text-[var(--ink-primary)] tabular-nums">
                  {formatEgp(openShift.opening_float_piasters)}
                </strong>
              </p>
            </div>
            <div className="flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)]">
              <EyeOff className="h-3.5 w-3.5 text-[var(--tone-info-ink)]" aria-hidden="true" />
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
              <h4 className="text-xs font-bold text-[var(--ink-primary)]">
                عدّ الفئات النقدية داخل الدرج
              </h4>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {EGP_DENOMINATIONS.map((d) => (
                  <div
                    key={d.piasters}
                    className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5"
                  >
                    <div className="mb-1 text-xs font-bold text-[var(--ink-secondary)] tabular-nums">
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
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-center text-sm font-bold text-[var(--ink-primary)] tabular-nums outline-none focus:border-[var(--ink-primary)]"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-3.5 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-4 lg:col-span-5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--ink-secondary)]">
                  مجموع الفئات المعدودة:
                </span>
                <span className="text-base font-extrabold text-[var(--ink-primary)] tabular-nums">
                  {formatEgp(countedCashPiasters)}
                </span>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  أو إدخال إجمالي الكاش المعدود يدوياً (ج.م)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={manualCashOverride}
                  onChange={(e) => setManualCashOverride(e.target.value)}
                  placeholder={(denomTotalPiasters / 100).toFixed(2)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-bold text-[var(--ink-primary)] tabular-nums"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-secondary)]">
                    Z-Report فيزا
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="تلقائي"
                    value={countedCardEgp}
                    onChange={(e) => setCountedCardEgp(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1.5 text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-secondary)]">
                    محافظ
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="تلقائي"
                    value={countedWalletEgp}
                    onChange={(e) => setCountedWalletEgp(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1.5 text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-secondary)]">
                    إنستاباي
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="تلقائي"
                    value={countedInstapayEgp}
                    onChange={(e) => setCountedInstapayEgp(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1.5 text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                disabled={closeBusy}
                loading={closeBusy}
                icon={<Lock className="h-3.5 w-3.5" aria-hidden="true" />}
                className="w-full"
              >
                {closeBusy ? 'جاري التقفيل والمطابقة...' : 'تقفيل الوردية الأعمى الآن'}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Closed Shifts Audit Table */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-[var(--ink-primary)]">
          سجل الورديات السابقة وفروق الجرد
        </h3>
        <DataTable
          columns={shiftColumns}
          rows={shifts}
          getRowKey={(s) => s.id}
          caption="سجل الورديات والتقفيل"
          emptyTitle="لا توجد ورديات مسجلة بعد"
          emptyDescription="افتح وردية جديدة لتبدأ في تسجيل المبيعات."
        />
      </div>

      {/* Discrepancy Resolution PIN Modal */}
      <ManagerPinModal
        open={resolveShift !== null}
        title="اعتماد تسوية فرق جرد الوردية"
        description={`الفرق بالدرج: ${formatEgp(resolveShift?.variance_cash_piasters)}. اختر طريقة المعالجة المحاسبية ثم أدخل الـ PIN للمتابعة.`}
        users={props.bootstrap.users}
        defaultReason="اعتماد تسوية فرق الوردية"
        extraContent={
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
              قرار التسوية المحاسبية
            </label>
            <select
              value={resolveChoice}
              onChange={(e) =>
                setResolveChoice(
                  e.target.value as 'write_off_to_shop' | 'charge_to_cashier' | 'recount_requested',
                )
              }
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-xs font-semibold text-[var(--ink-primary)]"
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

      <PrintPortal
        job={printJob}
        printConfig={props.bootstrap.print_config}
        onComplete={() => setPrintJob(null)}
      />
    </div>
  );
}
