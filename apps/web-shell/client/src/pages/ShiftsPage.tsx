import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  Clock,
  Coins,
  EyeOff,
  FileBarChart,
  Lock,
  Play,
  Printer,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { PrintPortal, type PrintJobSpec } from '../components/PrintPortal';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Modal,
  PageHeader,
  type DataTableColumn,
} from '../components/UiPrimitives';
import { apiGet, callKernelAction, fetchShiftZReportApi } from '../lib/api';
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
  const { lang, t, tx } = useI18n();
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
  const [resolveAttachment, setResolveAttachment] = useState<string>('');

  // Phase 10: Z-Report Modal, Dual-PIN Shift Handover, and Tip Payout
  const [zReportOpen, setZReportOpen] = useState<boolean>(false);
  const [zReportBusy, setZReportBusy] = useState<boolean>(false);
  const [zReportData, setZReportData] = useState<
    Awaited<ReturnType<typeof fetchShiftZReportApi>> | null
  >(null);
  const [zReportShift, setZReportShift] = useState<
    Pick<
      ShiftRecord,
      | 'id'
      | 'branch_id'
      | 'cashier_name'
      | 'status'
      | 'opened_at'
      | 'closed_at'
      | 'opening_float_piasters'
      | 'orders_count'
      | 'sales_total_piasters'
      | 'counted_cash_piasters'
      | 'counted_card_piasters'
      | 'counted_wallet_piasters'
      | 'counted_instapay_piasters'
      | 'expected_cash_piasters'
      | 'variance_cash_piasters'
      | 'discrepancy_resolution'
    > | null
  >(null);

  const [handoverIncomingUserId, setHandoverIncomingUserId] = useState<string>(
    props.bootstrap.users.find((u) => u.id !== props.user.id)?.id ?? props.user.id,
  );
  const [handoverOutgoingPin, setHandoverOutgoingPin] = useState<string>('');
  const [handoverIncomingPin, setHandoverIncomingPin] = useState<string>('');
  const [handoverBusy, setHandoverBusy] = useState<boolean>(false);

  const [tipAmountEgp, setTipAmountEgp] = useState<string>('');
  const [tipFromRole, setTipFromRole] = useState<'cash_drawer' | 'main_safe'>('cash_drawer');
  const [tipMethod, setTipMethod] = useState<'cash' | 'card' | 'wallet' | 'instapay'>('cash');
  const [tipNotes, setTipNotes] = useState<string>('');
  const [tipPinOpen, setTipPinOpen] = useState<boolean>(false);
  const [tipBusy, setTipBusy] = useState<boolean>(false);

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
  const openShiftAgeHours = useMemo(() => {
    if (!openShift?.opened_at) return 0;
    const ms = Date.parse(openShift.opened_at);
    return Number.isNaN(ms) ? 0 : (Date.now() - ms) / 3600000;
  }, [openShift?.opened_at]);
  const isAgedOpenShift = Boolean(openShift) && openShiftAgeHours >= 18;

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
          approver_pin: approval.pin,
          reason: approval.reason,
          ...(resolveAttachment.trim() ? { attachment_path: resolveAttachment.trim() } : {}),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
        overrideByUserId: approval.approverUserId,
        managerPin: approval.pin,
        reason: approval.reason,
      });
      setResolveShift(null);
      setResolveAttachment('');
      props.notify('success', 'تم اعتماد تسوية فرق الوردية وترحيل القيد بنجاح.');
      await Promise.all([loadShifts(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleOpenZReport = async (
    targetShift: NonNullable<typeof zReportShift>,
  ): Promise<void> => {
    setZReportShift(targetShift);
    setZReportOpen(true);
    setZReportBusy(true);
    try {
      const data = await fetchShiftZReportApi(targetShift.id);
      setZReportData(data);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
      setZReportOpen(false);
    } finally {
      setZReportBusy(false);
    }
  };

  const handleShiftHandover = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!openShift || !handoverIncomingUserId || !handoverOutgoingPin || !handoverIncomingPin) return;
    setHandoverBusy(true);
    try {
      const denomList = EGP_DENOMINATIONS.map((d) => ({
        denomination_piasters: d.piasters,
        count: denomCounts[d.piasters] ?? 0,
        movement: 'in',
      }));
      await callKernelAction({
        action: 'pos.shift.handover',
        payload: {
          shift_id: openShift.id,
          counted_cash_piasters: countedCashPiasters,
          outgoing_pin: handoverOutgoingPin.trim(),
          incoming_user_id: handoverIncomingUserId,
          incoming_pin: handoverIncomingPin.trim(),
          counted_denominations_json: JSON.stringify(denomList),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setHandoverOutgoingPin('');
      setHandoverIncomingPin('');
      props.notify('success', tx('تم تسليم الوردية وفتح الجديدة بنجاح.', 'Shift handover completed.'));
      await Promise.all([loadShifts(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setHandoverBusy(false);
    }
  };

  const handleExecuteTipPayout = async (approval: ManagerPinApproval): Promise<void> => {
    if (!openShift) return;
    const amt = parseEgpToPiasters(tipAmountEgp);
    if (amt <= 0) return;
    setTipBusy(true);
    try {
      await callKernelAction({
        action: 'pos.shift.tipPayout',
        payload: {
          shift_id: openShift.id,
          paid_from_account_role: tipFromRole,
          payment_method: tipMethod,
          amount_piasters: amt,
          approved_by_user_id: approval.approverUserId,
          recipient_notes: tipNotes.trim() || undefined,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
        overrideByUserId: approval.approverUserId,
        managerPin: approval.pin,
        reason: approval.reason,
      });
      setTipPinOpen(false);
      setTipAmountEgp('');
      setTipNotes('');
      props.notify('success', tx('تم صرف البقشيش وترحيل القيد.', 'Tip payout posted.'));
      await Promise.all([loadShifts(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setTipBusy(false);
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
      render: (s) => (
        <div className="flex flex-wrap items-center gap-2">
          {s.status === 'open' ? (
            <Badge tone="info">{tx('مفتوحة', 'Open')}</Badge>
          ) : s.status === 'pending_manager_approval' ? (
            <>
              <Badge tone="warning">{tx('بانتظار الاعتماد', 'Pending')}</Badge>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setResolveShift(s)}
                icon={<ShieldAlert className="h-3 w-3" aria-hidden="true" />}
              >
                {tx('اعتماد التسوية', 'Resolve')}
              </Button>
            </>
          ) : (
            <Badge tone="success">{tx('مغلقة', 'Closed')}</Badge>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleOpenZReport(s)}
            icon={<FileBarChart className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            {tx('تقرير Z', 'Z-Report')}
          </Button>
          {s.status === 'closed' && props.user.role_code !== 'cashier' ? (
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
          <div className="flex items-center gap-2">
            {openShift ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  void handleOpenZReport({
                    id: openShift.id,
                    branch_id: openShift.branch_id,
                    cashier_name: openShift.cashier_name,
                    status: 'open',
                    opened_at: openShift.opened_at,
                    closed_at: null,
                    opening_float_piasters: openShift.opening_float_piasters,
                    counted_cash_piasters: null,
                    counted_card_piasters: null,
                    counted_wallet_piasters: null,
                    counted_instapay_piasters: null,
                    expected_cash_piasters: null,
                    variance_cash_piasters: null,
                    discrepancy_resolution: null,
                    orders_count: 0,
                    sales_total_piasters: null,
                  })
                }
                icon={<FileBarChart className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('تقرير Z', 'Z-Report')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadShifts()}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              {t('refresh')}
            </Button>
          </div>
        }
      />

      {isAgedOpenShift ? (
        <div className="rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-xs font-bold text-[var(--tone-warning-ink)]">
          {tx(
            `تنبيه: الوردية الحالية مفتوحة منذ ${Math.floor(openShiftAgeHours)} ساعة — يُفضل إغلاقها أو تسليمها للوردية التالية.`,
            `Notice: Current shift has been open for ${Math.floor(openShiftAgeHours)} hours — close or handover recommended.`,
          )}
        </div>
      ) : null}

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
        <div className="space-y-6">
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
            <div className="flex flex-wrap items-center gap-2">
              {props.bootstrap.shift_controls ? (
                <div className="rounded-[var(--radius-control)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--tone-warning-ink)] tabular-nums">
                  {tx('حد تنبيه الدرج:', 'Drawer Limit:')}{' '}
                  {formatEgp(props.bootstrap.shift_controls.drawer_cash_alert_piasters)}
                </div>
              ) : null}
              <div className="flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)]">
                <EyeOff className="h-3.5 w-3.5 text-[var(--tone-info-ink)]" aria-hidden="true" />
                <span>التقفيل الأعمى نشط — الرصيد المتوقع مخفي لحين الإغلاق</span>
              </div>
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

          <div className="grid gap-6 xl:grid-cols-2">
            {/* Dual-PIN Shift Handover */}
            <Card className="space-y-3 p-5 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('تسليم الوردية (تقفيل وفتح فوري)', 'Dual-PIN Shift Handover')}
                  </h3>
                  <p className="text-[var(--ink-muted)]">
                    {tx(
                      'تسليم الدرج والعهد المعلقة من الكاشير المغادر إلى المستلم برقمي PIN',
                      'Closes current shift, opens next shift, and carries open courier custodies forward',
                    )}
                  </p>
                </div>
                <ArrowLeftRight className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              </div>
              <form
                onSubmit={(e) => {
                  void handleShiftHandover(e);
                }}
                className="space-y-3"
              >
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('الكاشير المستلم', 'Incoming Cashier')}
                    </label>
                    <select
                      value={handoverIncomingUserId}
                      onChange={(e) => setHandoverIncomingUserId(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                    >
                      {props.bootstrap.users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.role_code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('PIN المغادر', 'Outgoing PIN')}
                    </label>
                    <input
                      type="password"
                      value={handoverOutgoingPin}
                      onChange={(e) => setHandoverOutgoingPin(e.target.value)}
                      placeholder="••••"
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('PIN المستلم', 'Incoming PIN')}
                    </label>
                    <input
                      type="password"
                      value={handoverIncomingPin}
                      onChange={(e) => setHandoverIncomingPin(e.target.value)}
                      placeholder="••••"
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                      required
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between text-[var(--ink-muted)]">
                  <span>
                    {tx('النقدية المجردة للتسليم:', 'Counted handover float:')}{' '}
                    <strong className="text-[var(--ink-primary)] tabular-nums">
                      {formatEgp(countedCashPiasters)}
                    </strong>
                  </span>
                  <Button type="submit" variant="primary" size="sm" loading={handoverBusy}>
                    {tx('تسليم الوردية', 'Handover Shift')}
                  </Button>
                </div>
              </form>
            </Card>

            {/* Tip Payouts */}
            <Card className="space-y-3 p-5 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('صرف بقشيش الموظفين', 'Staff Tip Payouts')}
                  </h3>
                  <p className="text-[var(--ink-muted)]">
                    {tx(
                      'صرف مستحقات البقشيش من الدرج أو الخزنة الرئيسية باعتماد المدير',
                      'Disburse staff tips from drawer or main safe with manager approval',
                    )}
                  </p>
                </div>
                <Coins className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('المبلغ (ج.م)', 'Amount (EGP)')}
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.5"
                    value={tipAmountEgp}
                    onChange={(e) => setTipAmountEgp(e.target.value)}
                    placeholder="100"
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-bold tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('الصرف من', 'Paid From')}
                  </label>
                  <select
                    value={tipFromRole}
                    onChange={(e) => setTipFromRole(e.target.value as 'cash_drawer' | 'main_safe')}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                  >
                    <option value="cash_drawer">{tx('درج الكاشير', 'Cash Drawer')}</option>
                    <option value="main_safe">{tx('الخزنة الرئيسية', 'Main Safe')}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('الوسيلة', 'Method')}
                  </label>
                  <select
                    value={tipMethod}
                    onChange={(e) =>
                      setTipMethod(e.target.value as 'cash' | 'card' | 'wallet' | 'instapay')
                    }
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                  >
                    <option value="cash">{tx('كاش', 'Cash')}</option>
                    <option value="card">{tx('بنك / كارت', 'Card')}</option>
                    <option value="wallet">{tx('محفظة', 'Wallet')}</option>
                    <option value="instapay">{tx('إنستاباي', 'InstaPay')}</option>
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={tipNotes}
                  onChange={(e) => setTipNotes(e.target.value)}
                  placeholder={tx('ملاحظات المستفيد...', 'Recipient notes...')}
                  className="min-h-[var(--control-height)] flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={tipBusy || parseEgpToPiasters(tipAmountEgp) <= 0}
                  onClick={() => setTipPinOpen(true)}
                >
                  {tx('صرف بقشيش', 'Disburse Tips')}
                </Button>
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* Closed Shifts Audit Table */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-[var(--ink-primary)]">
          {tx('سجل الورديات السابقة وفروق الجرد', 'Shift History & Variance Log')}
        </h3>
        <DataTable
          columns={shiftColumns}
          rows={shifts}
          getRowKey={(s) => s.id}
          caption={tx('سجل الورديات والتقفيل', 'Shifts and closing log')}
          emptyTitle={tx('لا توجد ورديات مسجلة بعد', 'No shifts recorded yet')}
          emptyDescription={tx('افتح وردية جديدة لتبدأ في تسجيل المبيعات.', 'Open a new shift to begin recording sales.')}
        />
      </div>

      {/* Discrepancy Resolution PIN Modal */}
      <ManagerPinModal
        open={resolveShift !== null}
        title={tx('اعتماد تسوية فرق جرد الوردية', 'Approve Shift Variance Resolution')}
        description={tx(
          `الفرق بالدرج: ${formatEgp(resolveShift?.variance_cash_piasters, lang)}. اختر طريقة المعالجة ثم أدخل الرمز للمتابعة.`,
          `Drawer variance: ${formatEgp(resolveShift?.variance_cash_piasters, lang)}. Select resolution and enter PIN to continue.`,
        )}
        users={props.bootstrap.users}
        defaultReason={tx('اعتماد تسوية فرق الوردية', 'Shift variance resolution')}
        extraContent={
          <div className="space-y-3">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
                {tx('قرار التسوية المحاسبية', 'Resolution Action')}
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
                <option value="write_off_to_shop">{tx('تحميل على حساب المحل', 'Write Off to Store')}</option>
                <option value="charge_to_cashier">{tx('تسجيل العجز ذمة على الكاشير', 'Charge to Cashier')}</option>
                <option value="recount_requested">{tx('طلب إعادة العد', 'Request Recount')}</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
                {tx('مرفق أو رقم مرجع (اختياري)', 'Attachment Reference (Optional)')}
              </label>
              <input
                type="text"
                value={resolveAttachment}
                onChange={(e) => setResolveAttachment(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-xs text-[var(--ink-primary)]"
              />
            </div>
          </div>
        }
        onCancel={() => setResolveShift(null)}
        onConfirm={handleResolveDiscrepancy}
      />

      <ManagerPinModal
        open={tipPinOpen}
        title={tx('اعتماد صرف بقشيش الموظفين', 'Approve Staff Tip Payout')}
        description={tx(
          'صرف البقشيش من الدرج أو الخزنة يتطلب اعتماد + PIN المدير أو المالك.',
          'Staff tip disbursement requires Manager or Owner PIN approval.',
        )}
        users={props.bootstrap.users}
        defaultReason={tipNotes || 'صرف بقشيش وردية'}
        busy={tipBusy}
        onCancel={() => setTipPinOpen(false)}
        onConfirm={handleExecuteTipPayout}
      />

      <Modal
        open={zReportOpen}
        title={`${tx('تقرير Z للوردية', 'Shift Z-Report')} ${zReportShift?.cashier_name ?? ''}`}
        onClose={() => setZReportOpen(false)}
      >
        {zReportBusy ? (
          <p className="py-4 text-xs text-[var(--ink-muted)]">
            {tx('جاري تجهيز التقرير...', 'Loading Z-Report...')}
          </p>
        ) : zReportData ? (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5">
              <span className="font-bold text-[var(--ink-primary)]">
                {zReportShift?.status === 'open' ? tx('وردية مفتوحة', 'Open Shift') : tx('وردية مغلقة', 'Closed Shift')}
              </span>
              {zReportData.blind_masked ? (
                <Badge tone="warning">
                  <EyeOff className="mr-1 inline h-3 w-3" aria-hidden="true" />
                  {tx('وضع الجرد الأعمى مفعل', 'Blind Close Protected')}
                </Badge>
              ) : (
                <Badge tone="success">{tx('بيانات مكشوفة للإدارة', 'Full Audit View')}</Badge>
              )}
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  ['cash_piasters', tx('كاش', 'Cash')],
                  ['card_piasters', tx('فيزا / كارت', 'Card')],
                  ['wallet_piasters', tx('محفظة إلكترونية', 'Wallet')],
                  ['instapay_piasters', tx('إنستاباي', 'InstaPay')],
                  ['cod_piasters', tx('تحصيل مندوب (COD)', 'Courier COD')],
                  ['aggregator_piasters', tx('تطبيقات توصيل', 'Aggregators')],
                  ['refunds_piasters', tx('المرتجعات', 'Refunds')],
                  ['tips_piasters', tx('البقشيش', 'Tips')],
                ] as const
              ).map(([key, label]) => {
                const amount = zReportData.payment_totals[key] ?? null;
                return (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] px-3 py-2"
                  >
                    <span className="truncate font-semibold text-[var(--ink-secondary)]">
                      {label}
                    </span>
                    <span className="shrink-0 whitespace-nowrap font-bold tabular-nums text-[var(--ink-primary)]">
                      {amount === null ? tx('مخفي (أعمى)', 'Hidden') : formatEgp(amount)}
                    </span>
                  </div>
                );
              })}
            </div>

            {!zReportData.blind_masked && zReportData.channel_totals ? (
              <div className="grid gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5 sm:grid-cols-3">
                <div className="flex items-center justify-between sm:block">
                  <div className="text-[11px] text-[var(--ink-muted)]">{tx('صالة', 'Dine-In')}</div>
                  <div className="font-bold tabular-nums">{formatEgp(zReportData.channel_totals.dine_in_piasters ?? 0)}</div>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <div className="text-[11px] text-[var(--ink-muted)]">{tx('تيك أواي', 'Takeaway')}</div>
                  <div className="font-bold tabular-nums">{formatEgp(zReportData.channel_totals.takeaway_piasters ?? 0)}</div>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <div className="text-[11px] text-[var(--ink-muted)]">{tx('دليفري', 'Delivery')}</div>
                  <div className="font-bold tabular-nums">{formatEgp(zReportData.channel_totals.delivery_piasters ?? 0)}</div>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <div className="text-[11px] text-[var(--ink-muted)]">{tx('رسوم التوصيل', 'Delivery Fees')}</div>
                  <div className="font-bold tabular-nums">{formatEgp(zReportData.channel_totals.delivery_fees_piasters ?? 0)}</div>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <div className="text-[11px] text-[var(--ink-muted)]">{tx('خدمة الصالة', 'Service Charge')}</div>
                  <div className="font-bold tabular-nums">{formatEgp(zReportData.channel_totals.service_charge_piasters ?? 0)}</div>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <div className="text-[11px] text-[var(--ink-muted)]">{tx('الخصومات', 'Discounts')}</div>
                  <div className="font-bold tabular-nums text-[var(--tone-danger-ink)]">
                    -{formatEgp(zReportData.channel_totals.discounts_piasters ?? 0)}
                  </div>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-2">
                <div className="text-[11px] text-[var(--ink-muted)]">{tx('المصروفات', 'Expenses')}</div>
                <div className="font-bold">{zReportData.expenses.length}</div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-2">
                <div className="text-[11px] text-[var(--ink-muted)]">{tx('البقشيش', 'Tips')}</div>
                <div className="font-bold">{zReportData.tip_payouts.length}</div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-2">
                <div className="text-[11px] text-[var(--ink-muted)]">{tx('التوريدات', 'Deposits')}</div>
                <div className="font-bold">{zReportData.deposits.length}</div>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setZReportOpen(false)}>
                {tx('إغلاق', 'Close')}
              </Button>
              {!zReportData.blind_masked && zReportShift && zReportShift.status !== 'open' ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  icon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => {
                    const branchName =
                      props.bootstrap.branches.find((b) => b.id === zReportShift.branch_id)?.name ?? '';
                    setPrintJob({
                      templateId: 'thermal_80_daily_close',
                      dailyClose: {
                        shift_id: zReportShift.id,
                        branch_name: branchName,
                        cashier_name: zReportShift.cashier_name,
                        opened_at: zReportShift.opened_at,
                        closed_at: zReportShift.closed_at,
                        opening_float_piasters: zReportShift.opening_float_piasters,
                        orders_count: zReportShift.orders_count,
                        sales_total_piasters: zReportShift.sales_total_piasters ?? 0,
                        counted_cash_piasters: zReportShift.counted_cash_piasters,
                        counted_card_piasters: zReportShift.counted_card_piasters,
                        counted_wallet_piasters: zReportShift.counted_wallet_piasters,
                        counted_instapay_piasters: zReportShift.counted_instapay_piasters,
                        expected_cash_piasters: zReportShift.expected_cash_piasters,
                        variance_cash_piasters: zReportShift.variance_cash_piasters,
                        discrepancy_resolution: zReportShift.discrepancy_resolution,
                        channel_totals: zReportData.channel_totals ?? null,
                      },
                    });
                    setZReportOpen(false);
                  }}
                >
                  {tx('طباعة Z', 'Print Z')}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Modal>

      <PrintPortal
        job={printJob}
        printConfig={props.bootstrap.print_config}
        onComplete={() => setPrintJob(null)}
      />
    </div>
  );
}
