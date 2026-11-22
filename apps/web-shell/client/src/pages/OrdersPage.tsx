import { useEffect, useState } from 'react';
import {
  FileText,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  PageHeader,
  type BadgeTone,
} from '../components/UiPrimitives';
import { apiGet, callKernelAction } from '../lib/api';
import {
  ORDER_STATUS_AR,
  ORDER_TYPE_AR,
  PAYMENT_METHOD_AR,
  formatDateTime,
  formatEgp,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import type { AuthUser, BootstrapData, NavRoute, OrderRecord } from '../lib/types';

function orderStatusTone(status: string): BadgeTone {
  if (status === 'completed') return 'success';
  if (status === 'refunded' || status.startsWith('voided')) return 'danger';
  if (status === 'open' || status === 'on_hold' || status === 'partially_paid') return 'warning';
  return 'neutral';
}

export function OrdersPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  onNavigate: (route: NavRoute) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);

  // Refund drawer subform
  const [refundAmountEgp, setRefundAmountEgp] = useState<string>('');
  const [refundRestock, setRefundRestock] = useState<boolean>(true);
  const [refundReason, setRefundReason] = useState<string>('مرتجع عميل بالفاتورة');
  const [pinModalOpen, setPinModalOpen] = useState<boolean>(false);
  const [refundBusy, setRefundBusy] = useState<boolean>(false);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const loadOrders = async (): Promise<void> => {
    setLoading(true);
    try {
      const res = await apiGet<{ ok: boolean; error?: string; orders: OrderRecord[] }>(
        `/api/orders?branch_id=${encodeURIComponent(activeBranchId)}&limit=100`,
      );
      setOrders(res.orders);
      if (selectedOrder) {
        const refreshed = res.orders.find((o) => o.id === selectedOrder.id) ?? null;
        setSelectedOrder(refreshed);
      }
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOrders();
  }, [activeBranchId]);

  const openOrderDrawer = (order: OrderRecord): void => {
    setSelectedOrder(order);
    const maxRefund = (order.total_piasters + order.rounding_piasters) / 100;
    setRefundAmountEgp(maxRefund.toFixed(2));
    setRefundRestock(true);
    setRefundReason('مرتجع عميل بالفاتورة');
  };

  const handleConfirmRefund = async (approval: ManagerPinApproval): Promise<void> => {
    if (!selectedOrder) return;
    setRefundBusy(true);
    try {
      const amtPiasters = parseEgpToPiasters(refundAmountEgp);
      if (amtPiasters <= 0) {
        throw new Error('أدخل قيمة مرتجع صحيحة أكبر من الصفر.');
      }
      await callKernelAction({
        action: 'pos.order.refund',
        payload: {
          order_id: selectedOrder.id,
          amount_piasters: amtPiasters,
          restock: refundRestock ? 1 : 0,
          reason: refundReason.trim() || 'مرتجع عميل',
          approved_by_user_id: approval.approverUserId,
          refund_shift_id: props.bootstrap.open_shift?.id,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
        overrideByUserId: approval.approverUserId,
        managerPin: approval.pin,
        reason: approval.reason,
      });

      setPinModalOpen(false);
      props.notify(
        'success',
        refundRestock
          ? 'تم تنفيذ المرتجع وإرجاع الكمية للمخزون وعكس القيود المحاسبية بنجاح.'
          : 'تم تنفيذ المرتجع وتسجيله كتالف وعكس القيود المحاسبية بنجاح.',
      );
      await Promise.all([loadOrders(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setRefundBusy(false);
    }
  };

  const filtered = orders.filter((o) => {
    if (statusFilter !== 'all' && o.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      o.order_number.toLowerCase().includes(q) ||
      (o.customer_name ?? '').toLowerCase().includes(q) ||
      (o.customer_phone ?? '').includes(q)
    );
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="سجل الفواتير والمرتجعات"
        subtitle="كل الفواتير المسجلة بالفرع مع تفاصيل الأصناف، وسائل الدفع، والمرتجعات المعتمدة"
        actions={
          <button
            type="button"
            onClick={() => void loadOrders()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث السجل</span>
          </button>
        }
      />

      {/* Search & Status Filters */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 min-w-[220px]">
            <Search className="h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث برقم الفاتورة أو اسم/موبايل العميل..."
              className="w-full bg-transparent text-xs outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'all', label: 'الكل' },
              { id: 'completed', label: 'مكتملة' },
              { id: 'refunded', label: 'مرتجعة' },
              { id: 'open', label: 'مفتوحة' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  statusFilter === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title="لا توجد فواتير مطابقة للبحث"
          description="أتمّ أول عملية بيع من الكاشير لتظهر هنا الفاتورة مع قيدها المحاسبي وخصم المخزن."
          action={
            <button
              type="button"
              onClick={() => props.onNavigate('pos')}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
            >
              فتح الكاشير
            </button>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">رقم الفاتورة</th>
                  <th className="px-4 py-3 font-semibold">التاريخ والوقت</th>
                  <th className="px-4 py-3 font-semibold">العميل</th>
                  <th className="px-4 py-3 font-semibold">النوع</th>
                  <th className="px-4 py-3 font-semibold">الكاشير</th>
                  <th className="px-4 py-3 font-semibold">الإجمالي</th>
                  <th className="px-4 py-3 font-semibold">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((ord) => (
                  <tr
                    key={ord.id}
                    onClick={() => openOrderDrawer(ord)}
                    className="cursor-pointer transition-colors hover:bg-indigo-50/40"
                  >
                    <td className="px-4 py-3 font-bold text-indigo-700 tabular-nums">
                      {ord.order_number}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {formatDateTime(ord.completed_at ?? ord.created_at)}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-800">
                      {ord.customer_name ?? 'عميل عابر'}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {ORDER_TYPE_AR[ord.order_type] ?? ord.order_type}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{ord.cashier_name ?? '—'}</td>
                    <td className="px-4 py-3 font-extrabold text-slate-900 tabular-nums">
                      {formatEgp(ord.total_piasters)}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={orderStatusTone(ord.status)}>
                        {ORDER_STATUS_AR[ord.status] ?? ord.status}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Invoice Detail & Refund Drawer */}
      <Drawer
        open={selectedOrder !== null}
        title={`تفاصيل الفاتورة ${selectedOrder?.order_number ?? ''}`}
        subtitle={
          selectedOrder
            ? `${formatDateTime(selectedOrder.completed_at ?? selectedOrder.created_at)} · ${
                ORDER_STATUS_AR[selectedOrder.status] ?? selectedOrder.status
              }`
            : undefined
        }
        onClose={() => setSelectedOrder(null)}
        wide
      >
        {selectedOrder ? (
          <div className="space-y-5 text-xs">
            <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 sm:grid-cols-3">
              <div>
                <span className="text-slate-500">العميل:</span>
                <div className="mt-0.5 font-bold text-slate-900">
                  {selectedOrder.customer_name ?? 'عميل عابر'}
                </div>
              </div>
              <div>
                <span className="text-slate-500">القناة:</span>
                <div className="mt-0.5 font-bold text-slate-900">
                  {ORDER_TYPE_AR[selectedOrder.order_type] ?? selectedOrder.order_type}
                </div>
              </div>
              <div>
                <span className="text-slate-500">الحالة:</span>
                <div className="mt-0.5">
                  <Badge tone={orderStatusTone(selectedOrder.status)}>
                    {ORDER_STATUS_AR[selectedOrder.status] ?? selectedOrder.status}
                  </Badge>
                </div>
              </div>
            </div>

            {/* Items */}
            <div>
              <h4 className="mb-2 font-bold text-slate-900">الأصناف</h4>
              <div className="overflow-hidden rounded-xl border border-slate-200">
                <table className="w-full text-right">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-semibold">الصنف</th>
                      <th className="px-3 py-2 font-semibold">الكمية</th>
                      <th className="px-3 py-2 font-semibold">السعر</th>
                      <th className="px-3 py-2 font-semibold">الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedOrder.items.map((it) => (
                      <tr key={it.id} className={it.voided_at ? 'opacity-45 line-through' : ''}>
                        <td className="px-3 py-2 font-semibold text-slate-900">{it.item_name}</td>
                        <td className="px-3 py-2 tabular-nums">{it.quantity}</td>
                        <td className="px-3 py-2 tabular-nums">
                          {formatEgp(it.unit_price_piasters)}
                        </td>
                        <td className="px-3 py-2 font-bold tabular-nums">
                          {formatEgp(it.line_total_piasters)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Totals Breakdown */}
            <div className="space-y-1.5 rounded-xl border border-slate-200 p-3.5 tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span>صافي قبل الضريبة:</span>
                <span>{formatEgp(selectedOrder.subtotal_piasters)}</span>
              </div>
              {selectedOrder.discount_piasters > 0 ? (
                <div className="flex justify-between text-rose-600">
                  <span>الخصم:</span>
                  <span>-{formatEgp(selectedOrder.discount_piasters)}</span>
                </div>
              ) : null}
              <div className="flex justify-between text-slate-600">
                <span>ضريبة القيمة المضافة (14%):</span>
                <span>{formatEgp(selectedOrder.tax_piasters)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-extrabold text-slate-900">
                <span>الإجمالي النهائي:</span>
                <span>{formatEgp(selectedOrder.total_piasters)}</span>
              </div>
            </div>

            {/* Payments */}
            <div>
              <h4 className="mb-2 font-bold text-slate-900">المدفوعات المسجلة</h4>
              <div className="space-y-1.5">
                {selectedOrder.payments.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2"
                  >
                    <div className="flex items-center gap-2">
                      <Badge tone={p.payment_kind === 'refund' ? 'danger' : 'success'}>
                        {p.payment_kind === 'refund' ? 'مرتجع' : 'تحصيل'}
                      </Badge>
                      <span className="font-semibold text-slate-800">
                        {PAYMENT_METHOD_AR[p.payment_method] ?? p.payment_method}
                      </span>
                    </div>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {formatEgp(p.amount_piasters)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Refund Section for completed orders */}
            {selectedOrder.status === 'completed' ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-4 space-y-3">
                <div className="flex items-center gap-2 font-bold text-rose-900">
                  <RotateCcw className="h-4 w-4" />
                  <span>عمل مرتجع للفاتورة (يسمع في المخزن والضرائب والحسابات)</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-slate-700">
                      مبلغ المرتجع (ج.م)
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      value={refundAmountEgp}
                      onChange={(e) => setRefundAmountEgp(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-bold tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-slate-700">سبب المرتجع</label>
                    <input
                      type="text"
                      value={refundReason}
                      onChange={(e) => setRefundReason(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 font-semibold text-slate-800">
                  <input
                    type="checkbox"
                    checked={refundRestock}
                    onChange={(e) => setRefundRestock(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>إرجاع الكمية للمخزون الصالح للبيع (أوقف التحديد لتسجيله كتالف/هالك)</span>
                </label>
                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>طباعة الفاتورة</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPinModalOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>تنفيذ المرتجع بـ PIN المدير</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      <ManagerPinModal
        open={pinModalOpen}
        title="اعتماد مرتجع فاتورة"
        description={`سيتم رد مبلغ ${refundAmountEgp} ج.م للعميل بنفس وسيلة الدفع الأصلية ${
          refundRestock ? 'وإرجاع البضاعة للمخزن' : 'وقيدها كتالف'
        }.`}
        users={props.bootstrap.users}
        defaultReason={refundReason}
        busy={refundBusy}
        onCancel={() => setPinModalOpen(false)}
        onConfirm={handleConfirmRefund}
      />
    </div>
  );
}
