import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Plus,
  Receipt,
  RefreshCw,
  Trash2,
  Truck,
  UserPlus,
  Wallet,
} from 'lucide-react';
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  PageHeader,
  StatCard,
} from '../components/UiPrimitives';
import { apiGet, apiPost, callKernelAction } from '../lib/api';
import {
  ACCOUNT_ROLE_AR,
  PURCHASE_STATUS_AR,
  formatDateShort,
  formatEgp,
  formatNumber,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import type {
  AuthUser,
  BootstrapData,
  PurchaseInvoiceRecord,
  SupplierSummaryRecord,
} from '../lib/types';

interface DraftPurchaseLine {
  itemId: string;
  qty: string;
  unitCostEgp: string;
  applyVat14: boolean;
}

export function PurchasesPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [tab, setTab] = useState<'invoices' | 'suppliers'>('invoices');
  const [suppliers, setSuppliers] = useState<SupplierSummaryRecord[]>([]);
  const [invoices, setInvoices] = useState<PurchaseInvoiceRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  // Add Supplier Drawer
  const [supDrawerOpen, setSupDrawerOpen] = useState<boolean>(false);
  const [supName, setSupName] = useState<string>('');
  const [supPhone, setSupPhone] = useState<string>('');
  const [supTaxId, setSupTaxId] = useState<string>('');
  const [supTerms, setSupTerms] = useState<string>('آجل 30 يوم');
  const [supBusy, setSupBusy] = useState<boolean>(false);

  // Record Purchase Drawer
  const [invDrawerOpen, setInvDrawerOpen] = useState<boolean>(false);
  const [invSupplierId, setInvSupplierId] = useState<string>('');
  const [invWarehouseId, setInvWarehouseId] = useState<string>('');
  const [invNumber, setInvNumber] = useState<string>('');
  const [invDate, setInvDate] = useState<string>(new Date().toISOString().slice(0, 10));
  const [invLines, setInvLines] = useState<DraftPurchaseLine[]>([]);
  const [invBusy, setInvBusy] = useState<boolean>(false);

  // Settle Payment Drawer
  const [settleInvoice, setSettleInvoice] = useState<PurchaseInvoiceRecord | null>(null);
  const [settleAmountEgp, setSettleAmountEgp] = useState<string>('');
  const [settleAccountRole, setSettleAccountRole] = useState<
    'main_safe' | 'cash_drawer' | 'instapay' | 'mobile_wallet' | 'bank_card_pos'
  >('main_safe');
  const [settleBusy, setSettleBusy] = useState<boolean>(false);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const loadPurchases = async (): Promise<void> => {
    setLoading(true);
    try {
      const res = await apiGet<{
        ok: boolean;
        error?: string;
        suppliers: SupplierSummaryRecord[];
        invoices: PurchaseInvoiceRecord[];
      }>('/api/purchases');
      setSuppliers(res.suppliers);
      setInvoices(res.invoices);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPurchases();
  }, [activeBranchId]);

  const openNewPurchaseDrawer = (): void => {
    const firstSup = suppliers[0]?.id ?? props.bootstrap.suppliers[0]?.id ?? '';
    const branchWh =
      props.bootstrap.warehouses.find((w) => w.branch_id === activeBranchId)?.id ??
      props.bootstrap.warehouses[0]?.id ??
      '';
    const firstItem = props.bootstrap.stock_matrix.items[0];
    setInvSupplierId(firstSup);
    setInvWarehouseId(branchWh);
    setInvNumber(`PUR-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(10 + Math.random() * 90)}`);
    setInvDate(new Date().toISOString().slice(0, 10));
    setInvLines(
      firstItem
        ? [
            {
              itemId: firstItem.item_id,
              qty: '10',
              unitCostEgp: ((firstItem.avg_cost_milli_piasters || 10000000) / 100000).toFixed(2),
              applyVat14: true,
            },
          ]
        : [],
    );
    setInvDrawerOpen(true);
  };

  const handleCreateSupplier = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!supName.trim()) return;
    setSupBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.supplier.create',
        payload: {
          name: supName.trim(),
          phone: supPhone.trim() || undefined,
          tax_id: supTaxId.trim() || undefined,
          payment_terms: supTerms.trim() || undefined,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setSupDrawerOpen(false);
      setSupName('');
      setSupPhone('');
      setSupTaxId('');
      props.notify('success', 'تم إضافة المورد بنجاح.');
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSupBusy(false);
    }
  };

  const computeDraftTotals = (): { net: number; vat: number; total: number } => {
    let net = 0;
    let vat = 0;
    for (const line of invLines) {
      const qty = Math.max(0, Number.parseInt(line.qty || '0', 10) || 0);
      const unitPiasters = parseEgpToPiasters(line.unitCostEgp);
      const lineNet = qty * unitPiasters;
      const lineVat = line.applyVat14 ? Math.round(lineNet * 0.14) : 0;
      net += lineNet;
      vat += lineVat;
    }
    return { net, vat, total: net + vat };
  };

  const handleRecordPurchase = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!invSupplierId || !invWarehouseId || invLines.length === 0) return;
    setInvBusy(true);
    try {
      const apiLines = invLines.map((line) => {
        const qty = Math.max(1, Number.parseInt(line.qty || '1', 10) || 1);
        const unitPiasters = parseEgpToPiasters(line.unitCostEgp);
        const lineNet = qty * unitPiasters;
        const lineVat = line.applyVat14 ? Math.round(lineNet * 0.14) : 0;
        return {
          item_id: line.itemId,
          purchase_qty: qty,
          quantity_base_units: qty,
          unit_cost_milli_piasters: unitPiasters * 1000,
          line_net_piasters: lineNet,
          line_vat_piasters: lineVat,
        };
      });

      await apiPost('/api/purchases/record', {
        warehouse_id: invWarehouseId,
        supplier_id: invSupplierId,
        invoice_number: invNumber.trim(),
        invoice_date: invDate,
        lines: apiLines,
        actor_id: props.user.id,
        device_id: activeDeviceId,
      });

      setInvDrawerOpen(false);
      props.notify(
        'success',
        'تم تسجيل فاتورة الشراء، إضافة الكميات للمخزن، وترحيل قيد ضريبة المدخلات 14% وذمم المورد.',
      );
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setInvBusy(false);
    }
  };

  const handleSettleInvoice = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!settleInvoice) return;
    setSettleBusy(true);
    try {
      const amtPiasters = parseEgpToPiasters(settleAmountEgp);
      if (amtPiasters <= 0) throw new Error('أدخل مبلغ سداد صحيح');
      await apiPost('/api/purchases/settle', {
        purchase_invoice_id: settleInvoice.id,
        amount_piasters: amtPiasters,
        paid_from_account_role: settleAccountRole,
        actor_id: props.user.id,
        device_id: activeDeviceId,
      });
      setSettleInvoice(null);
      props.notify('success', 'تم تسجيل سداد المورد وتحديث القيد المحاسبي بنجاح.');
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSettleBusy(false);
    }
  };

  const totalPayables = invoices
    .filter((i) => i.status !== 'reversed')
    .reduce((sum, i) => sum + Math.max(0, i.total_piasters - i.paid_amount_piasters), 0);
  const totalPurchases = invoices
    .filter((i) => i.status !== 'reversed')
    .reduce((sum, i) => sum + i.total_piasters, 0);
  const totals = computeDraftTotals();

  return (
    <div className="space-y-6">
      <PageHeader
        title="الموردين وفواتير الشراء"
        subtitle="أدخل فواتير الشراء ليتغذى المخزون مباشرة ويتحدث متوسط التكلفة وتُسجّل ضريبة المدخلات 14% بالمحاسبة"
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadPurchases()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
            <button
              type="button"
              onClick={() => setSupDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              <UserPlus className="h-4 w-4" />
              <span>مورد جديد</span>
            </button>
            <button
              type="button"
              disabled={
                suppliers.length === 0 || props.bootstrap.stock_matrix.items.length === 0
              }
              onClick={openNewPurchaseDrawer}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              <span>فاتورة شراء جديدة</span>
            </button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="إجمالي المشتريات المسجلة"
          value={formatEgp(totalPurchases)}
          icon={<Receipt className="h-5 w-5" />}
          tone="info"
        />
        <StatCard
          label="ذمم مستحقة للموردين"
          value={formatEgp(totalPayables)}
          icon={<Wallet className="h-5 w-5" />}
          tone={totalPayables > 0 ? 'warning' : 'success'}
        />
        <StatCard
          label="عدد الموردين المعتمدين"
          value={formatNumber(suppliers.length)}
          icon={<Truck className="h-5 w-5" />}
          tone="neutral"
        />
      </div>

      {/* Sub-tabs */}
      <div className="flex gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setTab('invoices')}
          className={`rounded-lg px-4 py-2 text-xs font-bold ${
            tab === 'invoices'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          فواتير الشراء ({invoices.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('suppliers')}
          className={`rounded-lg px-4 py-2 text-xs font-bold ${
            tab === 'suppliers'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          دليل الموردين وأرصدتهم ({suppliers.length})
        </button>
      </div>

      {tab === 'invoices' ? (
        invoices.length === 0 ? (
          <EmptyState
            icon={<Receipt className="h-6 w-6" />}
            title="لا توجد فواتير شراء مسجلة بعد"
            description="أضف مورداً ومنتجاً ثم سجّل أول فاتورة شراء لإدخال البضاعة للمخزن وتحديث حسابات ضريبة القيمة المضافة."
            action={
              suppliers.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setSupDrawerOpen(true)}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
                >
                  إضافة أول مورد الآن
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openNewPurchaseDrawer}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
                >
                  تسجيل أول فاتورة شراء
                </button>
              )
            }
          />
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-semibold">رقم الفاتورة</th>
                    <th className="px-4 py-3 font-semibold">التاريخ</th>
                    <th className="px-4 py-3 font-semibold">المورد</th>
                    <th className="px-4 py-3 font-semibold">المخزن المستلم</th>
                    <th className="px-4 py-3 font-semibold">صافي + ضريبة 14%</th>
                    <th className="px-4 py-3 font-semibold">الإجمالي</th>
                    <th className="px-4 py-3 font-semibold">المتبقي</th>
                    <th className="px-4 py-3 font-semibold">الحالة / سداد</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((inv) => {
                    const remaining = Math.max(0, inv.total_piasters - inv.paid_amount_piasters);
                    return (
                      <tr key={inv.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-bold text-indigo-700 tabular-nums">
                          {inv.invoice_number}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {formatDateShort(inv.invoice_date)}
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {inv.supplier_name}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{inv.warehouse_name}</td>
                        <td className="px-4 py-3 text-slate-600 tabular-nums">
                          {formatEgp(inv.subtotal_piasters)} +{' '}
                          <span className="text-indigo-600 font-semibold">
                            {formatEgp(inv.vat_piasters)}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-bold text-slate-900 tabular-nums">
                          {formatEgp(inv.total_piasters)}
                        </td>
                        <td className="px-4 py-3 font-bold text-amber-700 tabular-nums">
                          {formatEgp(remaining)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge
                              tone={
                                inv.status === 'paid'
                                  ? 'success'
                                  : inv.status === 'reversed'
                                    ? 'danger'
                                    : 'warning'
                              }
                            >
                              {PURCHASE_STATUS_AR[inv.status] ?? inv.status}
                            </Badge>
                            {remaining > 0 && inv.status !== 'reversed' ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSettleInvoice(inv);
                                  setSettleAmountEgp((remaining / 100).toFixed(2));
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                <span>سداد</span>
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )
      ) : (
        <Card className="overflow-hidden">
          {suppliers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">لا يوجد موردون مسجلون.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-semibold">اسم المورد</th>
                    <th className="px-4 py-3 font-semibold">الهاتف</th>
                    <th className="px-4 py-3 font-semibold">الرقم الضريبي</th>
                    <th className="px-4 py-3 font-semibold">شروط الدفع</th>
                    <th className="px-4 py-3 font-semibold">إجمالي الفواتير</th>
                    <th className="px-4 py-3 font-semibold">الرصيد المتبقي له</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {suppliers.map((s) => {
                    const balance = Math.max(
                      0,
                      (s.total_invoiced_piasters ?? 0) - (s.total_paid_piasters ?? 0),
                    );
                    return (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-bold text-slate-900">{s.name}</td>
                        <td className="px-4 py-3 text-slate-600 tabular-nums">{s.phone ?? '—'}</td>
                        <td className="px-4 py-3 text-slate-600 tabular-nums">
                          {s.tax_id ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{s.payment_terms ?? '—'}</td>
                        <td className="px-4 py-3 font-semibold tabular-nums">
                          {formatEgp(s.total_invoiced_piasters ?? 0)}
                        </td>
                        <td className="px-4 py-3 font-extrabold text-amber-700 tabular-nums">
                          {formatEgp(balance)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Add Supplier Drawer */}
      <Drawer
        open={supDrawerOpen}
        title="إضافة مورد جديد"
        subtitle="بيانات المورد والشروط الضريبية"
        onClose={() => setSupDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateSupplier(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-slate-700">اسم المورد / الشركة</label>
            <input
              type="text"
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              placeholder="مثال: مصنع الدلتا للملابس"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">رقم الهاتف</label>
            <input
              type="tel"
              value={supPhone}
              onChange={(e) => setSupPhone(e.target.value)}
              placeholder="010xxxxxxxx"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              البطاقة الضريبية (اختياري)
            </label>
            <input
              type="text"
              value={supTaxId}
              onChange={(e) => setSupTaxId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">شروط السداد</label>
            <input
              type="text"
              value={supTerms}
              onChange={(e) => setSupTerms(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setSupDrawerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={supBusy}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white"
            >
              {supBusy ? 'جاري الحفظ...' : 'حفظ المورد'}
            </button>
          </div>
        </form>
      </Drawer>

      {/* Record Multi-Line Purchase Invoice Drawer */}
      <Drawer
        open={invDrawerOpen}
        title="تسجيل فاتورة شراء جديدة"
        subtitle="إدخال البضاعة للمخزن + تحديث التكلفة المرجحة + ترحيل قيد المورد وضريبة المدخلات 14%"
        onClose={() => setInvDrawerOpen(false)}
        wide
      >
        <form
          onSubmit={(e) => {
            void handleRecordPurchase(e);
          }}
          className="space-y-4 text-xs"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">المورد</label>
              <select
                value={invSupplierId}
                onChange={(e) => setInvSupplierId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                required
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">المخزن المستلم</label>
              <select
                value={invWarehouseId}
                onChange={(e) => setInvWarehouseId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                required
              >
                {props.bootstrap.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.branch_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">رقم فاتورة المورد</label>
              <input
                type="text"
                value={invNumber}
                onChange={(e) => setInvNumber(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-bold tabular-nums"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">تاريخ الفاتورة</label>
              <input
                type="date"
                value={invDate}
                onChange={(e) => setInvDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 tabular-nums"
                required
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800">بنود الفاتورة</span>
              <button
                type="button"
                onClick={() => {
                  const firstItem = props.bootstrap.stock_matrix.items[0];
                  if (!firstItem) return;
                  setInvLines((prev) => [
                    ...prev,
                    {
                      itemId: firstItem.item_id,
                      qty: '5',
                      unitCostEgp: ((firstItem.avg_cost_milli_piasters || 10000000) / 100000).toFixed(
                        2,
                      ),
                      applyVat14: true,
                    },
                  ]);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-bold text-indigo-700"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>إضافة صنف</span>
              </button>
            </div>

            {invLines.map((line, idx) => (
              <div
                key={idx}
                className="grid items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 sm:grid-cols-12"
              >
                <select
                  value={line.itemId}
                  onChange={(e) => {
                    const selected = props.bootstrap.stock_matrix.items.find(
                      (it) => it.item_id === e.target.value,
                    );
                    setInvLines((prev) =>
                      prev.map((l, i) =>
                        i === idx
                          ? {
                              ...l,
                              itemId: e.target.value,
                              unitCostEgp: selected
                                ? (selected.avg_cost_milli_piasters / 100000).toFixed(2)
                                : l.unitCostEgp,
                            }
                          : l,
                      ),
                    );
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold sm:col-span-5"
                >
                  {props.bootstrap.stock_matrix.items.map((it) => (
                    <option key={it.item_id} value={it.item_id}>
                      {it.name} ({it.sku})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min="1"
                  step="1"
                  placeholder="الكمية"
                  value={line.qty}
                  onChange={(e) =>
                    setInvLines((prev) =>
                      prev.map((l, i) => (i === idx ? { ...l, qty: e.target.value } : l)),
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center font-bold tabular-nums sm:col-span-2"
                />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="سعر الوحدة"
                  value={line.unitCostEgp}
                  onChange={(e) =>
                    setInvLines((prev) =>
                      prev.map((l, i) => (i === idx ? { ...l, unitCostEgp: e.target.value } : l)),
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center font-bold tabular-nums sm:col-span-2"
                />
                <label className="flex items-center justify-center gap-1 font-semibold text-slate-700 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={line.applyVat14}
                    onChange={(e) =>
                      setInvLines((prev) =>
                        prev.map((l, i) =>
                          i === idx ? { ...l, applyVat14: e.target.checked } : l,
                        ),
                      )
                    }
                  />
                  <span>+14%</span>
                </label>
                <div className="flex justify-end sm:col-span-1">
                  {invLines.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => setInvLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded p-1 text-rose-600 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 tabular-nums">
            <div className="flex justify-between text-slate-600">
              <span>إجمالي قيمة البضاعة (يُضاف للمخزون):</span>
              <span className="font-bold">{formatEgp(totals.net)}</span>
            </div>
            <div className="flex justify-between text-indigo-700">
              <span>ضريبة مدخلات المشتريات 14% (تُخصم من الضريبة المستحقة):</span>
              <span className="font-bold">{formatEgp(totals.vat)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-extrabold text-slate-900">
              <span>إجمالي الفاتورة على ذمة المورد:</span>
              <span>{formatEgp(totals.total)}</span>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setInvDrawerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={invBusy || totals.total <= 0}
              className="rounded-lg bg-indigo-600 px-5 py-2 font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {invBusy ? 'جاري الترحيل...' : 'حفظ الفاتورة وإدخال المخزون'}
            </button>
          </div>
        </form>
      </Drawer>

      {/* Settle Supplier Invoice Drawer */}
      <Drawer
        open={settleInvoice !== null}
        title={`سداد فاتورة المورد: ${settleInvoice?.invoice_number ?? ''}`}
        subtitle={settleInvoice?.supplier_name}
        onClose={() => setSettleInvoice(null)}
      >
        {settleInvoice ? (
          <form
            onSubmit={(e) => {
              void handleSettleInvoice(e);
            }}
            className="space-y-4 text-xs"
          >
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1 tabular-nums">
              <div className="flex justify-between">
                <span>إجمالي الفاتورة:</span>
                <strong>{formatEgp(settleInvoice.total_piasters)}</strong>
              </div>
              <div className="flex justify-between">
                <span>المدفوع سابقاً:</span>
                <strong>{formatEgp(settleInvoice.paid_amount_piasters)}</strong>
              </div>
              <div className="flex justify-between text-amber-700 font-bold">
                <span>المتبقي للسداد:</span>
                <span>
                  {formatEgp(
                    Math.max(0, settleInvoice.total_piasters - settleInvoice.paid_amount_piasters),
                  )}
                </span>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">مبلغ الدفعة (ج.م)</label>
              <input
                type="number"
                min="1"
                step="0.01"
                value={settleAmountEgp}
                onChange={(e) => setSettleAmountEgp(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">السداد من حساب</label>
              <select
                value={settleAccountRole}
                onChange={(e) =>
                  setSettleAccountRole(
                    e.target.value as
                      | 'main_safe'
                      | 'cash_drawer'
                      | 'instapay'
                      | 'mobile_wallet'
                      | 'bank_card_pos',
                  )
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
              >
                {(['main_safe', 'cash_drawer', 'instapay', 'mobile_wallet', 'bank_card_pos'] as const).map(
                  (role) => (
                    <option key={role} value={role}>
                      {ACCOUNT_ROLE_AR[role]}
                    </option>
                  ),
                )}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSettleInvoice(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={settleBusy}
                className="rounded-lg bg-emerald-600 px-5 py-2 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {settleBusy ? 'جاري السداد...' : 'تأكيد السداد'}
              </button>
            </div>
          </form>
        ) : null}
      </Drawer>
    </div>
  );
}
