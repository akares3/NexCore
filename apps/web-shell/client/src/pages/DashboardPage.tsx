import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Boxes,
  CheckCircle2,
  Circle,
  Database,
  FileCheck2,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { HorizontalBarChart, PaymentDonutChart } from '../components/Charts';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { Badge, Button, Card, Modal, PageHeader, StatCard } from '../components/UiPrimitives';
import { apiGet, apiPost, resetSystemDatabase } from '../lib/api';
import { formatEgp, formatNumber, translateErrorAr } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { PluginSlotHost } from '../plugins/slot-registry';
import type {
  AuthUser,
  BootstrapData,
  NavRoute,
  OwnerSummaryData,
  ProposalRecord,
} from '../lib/types';

export function DashboardPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute) => void;
  onRefresh: () => Promise<void>;
  onResetComplete: (nextBootstrap: BootstrapData | null, message: string) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { t, tx } = useI18n();
  const [ownerData, setOwnerData] = useState<OwnerSummaryData | null>(null);
  const [loadingOwner, setLoadingOwner] = useState<boolean>(false);
  const [resetModalMode, setResetModalMode] = useState<'empty' | 'demo' | null>(null);
  const [newOrgName, setNewOrgName] = useState<string>('شركتي الجديدة');
  const [newBranchName, setNewBranchName] = useState<string>('الفرع الرئيسي');
  const [resetOwnerPin, setResetOwnerPin] = useState<string>('');
  const [resetBusy, setResetBusy] = useState<boolean>(false);

  const [pendingProposal, setPendingProposal] = useState<ProposalRecord | null>(null);
  const [proposalBusy, setProposalBusy] = useState<boolean>(false);

  const loadOwnerSummary = async (): Promise<void> => {
    setLoadingOwner(true);
    try {
      const res = await apiGet<{ ok: boolean; error?: string } & OwnerSummaryData>(
        `/api/owner/summary?branch_id=${encodeURIComponent(props.bootstrap.active_branch_id)}`,
      );
      setOwnerData({
        branch_id: res.branch_id,
        summary: res.summary,
        parity: res.parity,
        stock_parity: res.stock_parity,
        outbox_counts: res.outbox_counts,
      });
    } catch {
      // Non-fatal while initializing
    } finally {
      setLoadingOwner(false);
    }
  };

  useEffect(() => {
    void loadOwnerSummary();
  }, [props.bootstrap.active_branch_id, props.bootstrap.setup_progress.orders_count]);

  const progress = props.bootstrap.setup_progress;
  const checklist: Array<{
    key: string;
    title: string;
    detail: string;
    done: boolean;
    route: NavRoute;
    cta: string;
  }> = [
    {
      key: 'branches',
      title: '1. تجهيز الفروع والمخازن',
      detail: `موجود حالياً: ${progress.branches_count} فرع و ${progress.warehouses_count} مخزن`,
      done: progress.branches_count >= 1 && progress.warehouses_count >= 1,
      route: 'settings',
      cta: 'إدارة الفروع',
    },
    {
      key: 'suppliers',
      title: '2. تسجيل الموردين',
      detail: `موردين مسجلين: ${progress.suppliers_count} مورد`,
      done: progress.suppliers_count >= 1,
      route: 'purchases',
      cta: 'إضافة مورد',
    },
    {
      key: 'items',
      title: '3. تعريف المنتجات والتصنيفات والأسعار',
      detail: `أصناف نشطة بالنظام: ${progress.items_count} صنف`,
      done: progress.items_count >= 1,
      route: 'catalog',
      cta: 'إضافة منتجات',
    },
    {
      key: 'purchases',
      title: '4. إدخال فاتورة شراء أو رصيد افتتاحي للمخزن',
      detail: `فواتير الشراء المسجلة: ${progress.purchases_count} فاتورة`,
      done: progress.purchases_count >= 1,
      route: 'purchases',
      cta: 'تسجيل شراء',
    },
    {
      key: 'sales',
      title: '5. فتح الوردية وإتمام أول فاتورة بيع بالـ POS',
      detail: `فواتير مكتملة: ${progress.orders_count} فاتورة`,
      done: progress.orders_count >= 1,
      route: 'pos',
      cta: 'فتح الكاشير',
    },
  ];

  const completedSteps = checklist.filter((c) => c.done).length;
  const totalPieces = props.bootstrap.stock_matrix.items.reduce(
    (sum, i) => sum + i.total_on_hand_base_units,
    0,
  );
  const lowStockItems = props.bootstrap.stock_matrix.items.filter((i) => i.is_low_stock);
  const pendingProposals = props.bootstrap.proposals.filter(
    (p) => p.status === 'pending_approval',
  );

  // Stock value per warehouse chart
  const stockByWarehouse = props.bootstrap.warehouses.map((wh) => {
    let qty = 0;
    let valuePiasters = 0;
    for (const item of props.bootstrap.stock_matrix.items) {
      const cell = item.by_warehouse.find((c) => c.warehouse_id === wh.id);
      if (cell && cell.on_hand_base_units > 0) {
        qty += cell.on_hand_base_units;
        valuePiasters += Math.round((cell.on_hand_base_units * item.avg_cost_milli_piasters) / 1000);
      }
    }
    return {
      label: wh.name,
      sublabel: wh.branch_name,
      value: Math.max(qty, 0),
      formattedValue: `${formatNumber(qty)} قطعة · ${formatEgp(valuePiasters)}`,
      colorClass: 'bg-[var(--ink-primary)]',
    };
  });

  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === props.bootstrap.active_branch_id)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const handleConfirmReset = async (): Promise<void> => {
    if (!resetModalMode || !resetOwnerPin.trim()) return;
    setResetBusy(true);
    try {
      await resetSystemDatabase({
        mode: resetModalMode,
        ownerPin: resetOwnerPin.trim(),
        organizationName: resetModalMode === 'empty' ? newOrgName.trim() : undefined,
        branchName: resetModalMode === 'empty' ? newBranchName.trim() : undefined,
      });
      const modeLabel =
        resetModalMode === 'empty'
          ? 'تم تهيئة شركة جديدة فاضية من الصفر بنجاح. سجّل الدخول مجدداً.'
          : 'تم إعادة تحميل بيانات كايرو ستوديو التجريبية بنجاح. سجّل الدخول مجدداً.';
      setResetModalMode(null);
      setResetOwnerPin('');
      props.onResetComplete(null, modeLabel);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setResetBusy(false);
    }
  };

  const handleApproveProposal = async (approval: ManagerPinApproval): Promise<void> => {
    if (!pendingProposal) return;
    setProposalBusy(true);
    try {
      await apiPost('/api/proposals/approve', {
        proposal_id: pendingProposal.proposal_id,
        approver_user_id: approval.approverUserId,
        approver_pin: approval.pin,
        device_id: activeDeviceId,
        reason: approval.reason,
      });
      setPendingProposal(null);
      props.notify('success', 'تم اعتماد المقترح وتنفيذ التحويل المخزني بنجاح.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setProposalBusy(false);
    }
  };

  const handleRejectProposal = async (proposal: ProposalRecord): Promise<void> => {
    try {
      await apiPost('/api/proposals/reject', {
        proposal_id: proposal.proposal_id,
        reason: 'مرفوض من لوحة المالك',
      });
      props.notify('info', 'تم رفض المقترح وحفظ السجل.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('dashboardTitle')}
        subtitle={`${tx('الفرع النشط', 'Active branch')}: ${props.bootstrap.branches.find((b) => b.id === props.bootstrap.active_branch_id)?.name ?? tx('الرئيسي', 'Main')}`}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadOwnerSummary()}
              disabled={loadingOwner}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loadingOwner ? 'animate-spin' : ''}`} />}
            >
              {t('refresh')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => props.onNavigate('pos')}
              icon={<ShoppingBag className="h-4 w-4" />}
            >
              {t('routePos')}
            </Button>
          </>
        }
      />

      {/* Data Transparency Banner: How data enters NexCore */}
      <Card className="border-[var(--outline-strong)] bg-[var(--surface-base)] p-5">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Database className="h-4 w-4 text-[var(--ink-primary)]" aria-hidden="true" />
              <span className="text-sm font-bold text-[var(--ink-primary)]">
                {props.bootstrap.data_mode === 'demo'
                  ? 'أنت الآن تستعرض بيانات تجريبية جاهزة (كايرو ستوديو)'
                  : 'أنت الآن تعمل على شركة جديدة ببيانات حقيقية من إدخالك'}
              </span>
              <Badge tone={props.bootstrap.data_mode === 'demo' ? 'warning' : 'success'}>
                {props.bootstrap.data_mode === 'demo' ? 'وضع العرض التجريبي' : 'قاعدة بيانات حية'}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
              كل رقم تراه هنا له مصدر واضح: المنتجات والموردين من إدخالك، المخزون يزيد بفواتير الشراء أو الرصيد الافتتاحي وينقص تلقائياً بالبيع في الكاشير، وكل عملية ترحّل قيودها إلى المحاسبة تلقائياً.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {props.bootstrap.data_mode === 'demo' ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setResetModalMode('empty')}
              >
                ابدأ بشركة جديدة من الصفر (بيانات فاضية)
              </Button>
            ) : (
              <button
                type="button"
                onClick={() => setResetModalMode('demo')}
                className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-1.5 text-xs font-bold text-[var(--tone-warning-ink)] hover:opacity-90"
              >
                تحميل بيانات العرض التجريبية للمعاينة
              </button>
            )}
          </div>
        </div>

        {/* 5-step Guided Onboarding Checklist */}
        <div className="mt-4 border-t border-[var(--outline-subtle)] pt-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[var(--ink-primary)]">
              خريطة إدخال البيانات خطوة بخطوة ({completedSteps} / {checklist.length} مكتمل)
            </span>
            <span className="font-semibold text-[var(--ink-secondary)]">
              اضغط على أي خطوة للانتقال المباشر لشاشة الإدخال
            </span>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-5">
            {checklist.map((step) => (
              <button
                key={step.key}
                type="button"
                onClick={() => props.onNavigate(step.route)}
                className={`flex flex-col justify-between rounded-[var(--radius-card)] border p-3 text-right transition-all hover:shadow-[var(--elevation-sm)] ${
                  step.done
                    ? 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)]'
                    : 'border-[var(--outline-subtle)] bg-[var(--surface-subtle)] hover:border-[var(--outline-strong)]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--ink-primary)]">{step.title}</span>
                    {step.done ? (
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Circle
                        className="h-4 w-4 shrink-0 text-[var(--ink-muted)]"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--ink-secondary)]">{step.detail}</p>
                </div>
                <div className="mt-2.5 flex items-center gap-1 text-[11px] font-bold text-[var(--ink-primary)]">
                  <span>{step.cta}</span>
                  <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                </div>
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Top KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label={tx('إجمالي مبيعات الفرع', 'Branch Sales')}
          value={formatEgp(ownerData?.summary.total_sales_piasters ?? 0)}
          hint={tx(
            `${formatNumber(ownerData?.summary.completed_orders_count ?? 0)} فاتورة مكتملة`,
            `${formatNumber(ownerData?.summary.completed_orders_count ?? 0)} completed invoices`,
          )}
          icon={<TrendingUp className="h-5 w-5" />}
          tone="info"
        />
        <StatCard
          label={tx('نقدية الدرج المتوقعة', 'Expected Drawer Cash')}
          value={formatEgp(
            props.bootstrap.open_shift
              ? (ownerData?.summary.open_shift_expected_cash_piasters ??
                  ownerData?.summary.expected_cash_total_piasters ??
                  0)
              : (ownerData?.summary.expected_cash_total_piasters ?? 0),
          )}
          hint={
            props.bootstrap.open_shift
              ? tx('الوردية المفتوحة + المبيعات النقدية', 'Open shift + cash sales')
              : tx('إجمالي نقدية الورديات المتوقعة', 'All shifts expected cash')
          }
          icon={<FileCheck2 className="h-5 w-5" />}
          tone="success"
        />
        <StatCard
          label={tx('إجمالي المخزون بكل المخازن', 'Total Stock Units')}
          value={tx(`${formatNumber(totalPieces)} قطعة`, `${formatNumber(totalPieces)} pcs`)}
          hint={tx(
            `${props.bootstrap.stock_matrix.items.length} صنف مسجّل`,
            `${props.bootstrap.stock_matrix.items.length} active items`,
          )}
          icon={<Boxes className="h-5 w-5" />}
          tone="neutral"
        />
        <StatCard
          label={tx('نواقص تحتاج تغذية', 'Low Stock Items')}
          value={formatNumber(lowStockItems.length)}
          hint={
            ownerData?.parity.ok && ownerData?.stock_parity.ok
              ? tx('تطابق المحاسبة والمخزون: 0 قرش فرق', 'GL & Stock parity: 0 diff')
              : tx('مراجعة حالة التطابق', 'Check parity status')
          }
          icon={<AlertTriangle className="h-5 w-5" />}
          tone={lowStockItems.length > 0 ? 'warning' : 'success'}
        />
      </div>

      {/* Parity Trust Bar */}
      {ownerData ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-4 py-3 text-xs shadow-[var(--elevation-sm)]">
          <div className="flex items-center gap-2 font-semibold text-[var(--ink-secondary)]">
            <ShieldCheck
              className={`h-4 w-4 ${
                ownerData.parity.ok && ownerData.stock_parity.ok
                  ? 'text-[var(--tone-success-ink)]'
                  : 'text-[var(--tone-warning-ink)]'
              }`}
              aria-hidden="true"
            />
            <span>
              {tx(
                'حالة المزامنة وتطابق السجلات: كل المبيعات وحركات المخزن متطابقة بالقرش بين الكاشير والمحاسبة ونسخة المالك (الفرق = 0)',
                'Sync & Ledger Parity: all sales and stock movements match to the exact piaster across POS, Ledger, and Owner view (diff = 0)',
              )}
            </span>
          </div>
          <Badge tone={ownerData.parity.ok && ownerData.stock_parity.ok ? 'success' : 'warning'}>
            {ownerData.parity.ok && ownerData.stock_parity.ok
              ? tx('متطابق 100%', '100% Matched')
              : tx('قيد المزامنة', 'Syncing')}
          </Badge>
        </div>
      ) : null}

      {/* Plugin Dashboard Widgets Slot Host */}
      <PluginSlotHost
        slotKind="dashboard_widget"
        context={{
          bootstrap: props.bootstrap,
          user: props.user,
          onNavigate: (target) => props.onNavigate(typeof target === 'string' ? target : target.route),
          onRefresh: props.onRefresh,
          notify: props.notify,
        }}
      />

      {/* Charts Row */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                توزيع المبيعات حسب وسيلة الدفع
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">تجميع لحظي من فواتير الفرع النشط</p>
            </div>
            <button
              type="button"
              onClick={() => props.onNavigate('accounting')}
              className="text-xs font-bold text-[var(--ink-primary)] underline-offset-4 hover:underline"
            >
              التفاصيل المالية ←
            </button>
          </div>
          <PaymentDonutChart
            slices={[
              {
                label: 'نقدي (كاش)',
                valuePiasters: ownerData?.summary.cash_sales_piasters ?? 0,
                color: '#171717',
              },
              {
                label: 'فيزا / بطاقة',
                valuePiasters: ownerData?.summary.card_sales_piasters ?? 0,
                color: '#0369a1',
              },
              {
                label: 'محفظة إلكترونية',
                valuePiasters: ownerData?.summary.wallet_sales_piasters ?? 0,
                color: '#146c43',
              },
              {
                label: 'إنستاباي InstaPay',
                valuePiasters: ownerData?.summary.instapay_sales_piasters ?? 0,
                color: '#9a3412',
              },
            ]}
          />
        </Card>

        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                توزيع الكميات وقيمة المخزون بالمخازن
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">الرصيد الفعلي المتاح في كل مخزن</p>
            </div>
            <button
              type="button"
              onClick={() => props.onNavigate('stock')}
              className="text-xs font-bold text-[var(--ink-primary)] underline-offset-4 hover:underline"
            >
              مصفوفة الفروع ←
            </button>
          </div>
          <HorizontalBarChart items={stockByWarehouse} />
        </Card>
      </div>

      {/* Bottom Row: Low Stock Table + NexPilot AI Dry-Run Proposals */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="p-5 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">تنبيهات نواقص المخزون</h3>
              <p className="text-xs text-[var(--ink-muted)]">
                أصناف وصلت أو اقتربت من حد إعادة الطلب في مخزن أو أكثر
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => props.onNavigate('stock')}
            >
              عمل تحويل / تغذية
            </Button>
          </div>
          {lowStockItems.length === 0 ? (
            <div className="rounded-[var(--radius-card)] bg-[var(--surface-subtle)] p-6 text-center text-xs text-[var(--ink-muted)]">
              كل الأصناف متوفرة بكميات آمنة فوق حد إعادة الطلب.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[var(--outline-subtle)] text-[var(--ink-secondary)]">
                  <tr>
                    <th className="pb-2.5 font-semibold">الصنف</th>
                    <th className="pb-2.5 font-semibold">SKU</th>
                    <th className="pb-2.5 font-semibold">حد الطلب</th>
                    <th className="pb-2.5 font-semibold">إجمالي متاح</th>
                    <th className="pb-2.5 font-semibold">المخزن الناقص</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--outline-subtle)]">
                  {lowStockItems.slice(0, 8).map((item) => {
                    const lowCells = item.by_warehouse.filter((c) => c.is_low_stock);
                    return (
                      <tr key={item.item_id} className="hover:bg-[var(--surface-subtle)]">
                        <td className="py-2.5 font-bold text-[var(--ink-primary)]">{item.name}</td>
                        <td className="py-2.5 text-[var(--ink-muted)] tabular-nums">{item.sku}</td>
                        <td className="py-2.5 text-[var(--ink-secondary)] tabular-nums">
                          {item.reorder_level_base_units}
                        </td>
                        <td className="py-2.5 font-bold text-[var(--ink-primary)] tabular-nums">
                          {item.total_on_hand_base_units}
                        </td>
                        <td className="py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {lowCells.map((c) => (
                              <Badge key={c.warehouse_id} tone="warning">
                                {c.branch_name}: {c.on_hand_base_units}
                              </Badge>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="p-5 lg:col-span-5">
          <div className="mb-4 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--tone-info-ink)]" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                مقترحات المساعد الذكي (NexPilot)
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                لا يتم تنفيذ أي مقترح تلقائياً — يتطلب اعتماد + PIN المدير أو المالك
              </p>
            </div>
          </div>

          {pendingProposals.length === 0 ? (
            <div className="rounded-[var(--radius-card)] bg-[var(--surface-subtle)] p-6 text-center text-xs text-[var(--ink-muted)]">
              لا توجد مقترحات معلّقة حالياً.
            </div>
          ) : (
            <div className="space-y-3">
              {pendingProposals.map((p) => (
                <div
                  key={p.proposal_id}
                  className="rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3.5"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <Badge tone="warning">بانتظار موافقة المالك</Badge>
                    <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {p.action_name}
                    </span>
                  </div>
                  <p className="text-xs font-medium leading-relaxed text-[var(--ink-primary)]">
                    {p.summary_ar}
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => setPendingProposal(p)}
                    >
                      اعتماد بـ PIN وتنفيذ
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleRejectProposal(p)}
                    >
                      رفض
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Confirm System Reset Modal */}
      <Modal
        open={resetModalMode !== null}
        title={
          resetModalMode === 'empty'
            ? 'بدء شركة جديدة من الصفر (مسح الديمو)'
            : 'إعادة تحميل بيانات العرض التجريبية (كايرو ستوديو)'
        }
        onClose={() => {
          setResetModalMode(null);
          setResetOwnerPin('');
        }}
      >
        <div className="space-y-4">
          <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
            {resetModalMode === 'empty'
              ? 'سيتم إنشاء قاعدة بيانات نظيفة تماماً باسم شركتك الجديدة: بدون أي منتجات أو موردين أو فواتير تجريبية، لتبدأ بإدخال بياناتك الحقيقية من الخطوة الأولى. رقم الدخول الافتراضي للمالك هو 0000.'
              : 'سيتم إعادة ضبط قاعدة البيانات إلى نموذج كايرو ستوديو التجريبي (فرع المعادي + مدينة نصر + 11 منتج + موردين + عملاء).'}
          </p>

          {resetModalMode === 'empty' ? (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  اسم شركتك / نشاطك التجاري
                </label>
                <input
                  type="text"
                  value={newOrgName}
                  onChange={(e) => setNewOrgName(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  اسم الفرع الرئيسي
                </label>
                <input
                  type="text"
                  value={newBranchName}
                  onChange={(e) => setNewBranchName(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                />
              </div>
            </div>
          ) : null}

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              الرقم السري للمالك للتأكيد (Owner PIN)
            </label>
            <input
              type="password"
              inputMode="numeric"
              value={resetOwnerPin}
              onChange={(e) => setResetOwnerPin(e.target.value)}
              placeholder="••••"
              className="w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-lg font-bold tracking-[0.35em] text-[var(--ink-primary)] tabular-nums outline-none focus:border-[var(--ink-primary)] focus:bg-[var(--surface-base)]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setResetModalMode(null);
                setResetOwnerPin('');
              }}
            >
              إلغاء
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={resetBusy || !resetOwnerPin.trim()}
              loading={resetBusy}
              onClick={() => void handleConfirmReset()}
            >
              {resetBusy ? 'جاري التهيئة...' : 'تأكيد وتنفيذ'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Approve Proposal with PIN Modal */}
      <ManagerPinModal
        open={pendingProposal !== null}
        title="اعتماد وتنفيذ مقترح NexPilot"
        description={pendingProposal?.summary_ar ?? ''}
        users={props.bootstrap.users}
        defaultReason="موافقة المالك على مقترح الذكاء الاصطناعي"
        busy={proposalBusy}
        onCancel={() => setPendingProposal(null)}
        onConfirm={handleApproveProposal}
      />
    </div>
  );
}
