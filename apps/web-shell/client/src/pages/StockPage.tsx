import { useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Plus,
  Search,
  Trash2,
  Truck,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  PageHeader,
  StatCard,
} from '../components/UiPrimitives';
import { callKernelAction } from '../lib/api';
import {
  TRANSFER_STATUS_AR,
  formatDateTime,
  formatNumber,
  translateErrorAr,
} from '../lib/format';
import type { AuthUser, BootstrapData, NavRoute, StockTransferRecord } from '../lib/types';

export function StockPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  onNavigate: (route: NavRoute) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [search, setSearch] = useState<string>('');
  const [lowStockOnly, setLowStockOnly] = useState<boolean>(false);

  // Transfer Dispatch Drawer
  const [dispatchOpen, setDispatchOpen] = useState<boolean>(false);
  const [fromWhId, setFromWhId] = useState<string>(props.bootstrap.warehouses[0]?.id ?? '');
  const [toWhId, setToWhId] = useState<string>(
    props.bootstrap.warehouses[1]?.id ?? props.bootstrap.warehouses[0]?.id ?? '',
  );
  const [dispatchLines, setDispatchLines] = useState<Array<{ itemId: string; qty: number }>>([
    { itemId: props.bootstrap.stock_matrix.items[0]?.item_id ?? '', qty: 5 },
  ]);
  const [dispatchNotes, setDispatchNotes] = useState<string>('تغذية مخزنية بين الفروع');
  const [dispatchBusy, setDispatchBusy] = useState<boolean>(false);

  // Confirm Receive Drawer
  const [receiveTransfer, setReceiveTransfer] = useState<StockTransferRecord | null>(null);
  const [receivedMap, setReceivedMap] = useState<Record<string, number>>({});
  const [receiveNotes, setReceiveNotes] = useState<string>('تم الاستلام بالمخزن');
  const [receiveBusy, setReceiveBusy] = useState<boolean>(false);

  // Waste Drawer
  const [wasteOpen, setWasteOpen] = useState<boolean>(false);
  const [wasteWhId, setWasteWhId] = useState<string>(props.bootstrap.warehouses[0]?.id ?? '');
  const [wasteItemId, setWasteItemId] = useState<string>(
    props.bootstrap.stock_matrix.items[0]?.item_id ?? '',
  );
  const [wasteQty, setWasteQty] = useState<string>('1');
  const [wasteReason, setWasteReason] = useState<string>('تالف أثناء العرض / التخزين');
  const [wasteBusy, setWasteBusy] = useState<boolean>(false);

  // Stock Reconcile Drawer
  const [reconcileOpen, setReconcileOpen] = useState<boolean>(false);
  const [reconcileWhId, setReconcileWhId] = useState<string>(
    props.bootstrap.warehouses[0]?.id ?? '',
  );
  const [countedQuantities, setCountedQuantities] = useState<Record<string, number>>({});
  const [reconcilePinOpen, setReconcilePinOpen] = useState<boolean>(false);
  const [reconcileBusy, setReconcileBusy] = useState<boolean>(false);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const matrix = props.bootstrap.stock_matrix;
  const items = matrix.items.filter((i) => {
    if (lowStockOnly && !i.is_low_stock) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      i.name.toLowerCase().includes(q) ||
      i.sku.toLowerCase().includes(q) ||
      (i.barcode ?? '').toLowerCase().includes(q)
    );
  });

  const whNameMap = new Map(props.bootstrap.warehouses.map((w) => [w.id, `${w.name} (${w.branch_name})`]));
  const itemNameMap = new Map(matrix.items.map((i) => [i.item_id, i.name]));

  const handleOpenDispatch = (): void => {
    const whs = props.bootstrap.warehouses;
    setFromWhId(whs[0]?.id ?? '');
    setToWhId(whs[1]?.id ?? whs[0]?.id ?? '');
    setDispatchLines([{ itemId: matrix.items[0]?.item_id ?? '', qty: 5 }]);
    setDispatchOpen(true);
  };

  const handleDispatchSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const validLines = dispatchLines.filter((l) => l.itemId && l.qty > 0);
    if (validLines.length === 0) return;
    setDispatchBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.transfer.dispatch',
        payload: {
          from_warehouse_id: fromWhId,
          to_warehouse_id: toWhId,
          items: validLines.map((l) => ({ item_id: l.itemId, quantity_base_units: l.qty })),
          notes: dispatchNotes.trim() || undefined,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setDispatchOpen(false);
      props.notify('success', 'تم إرسال التحويل المخزني بنجاح وأصبح "بالطريق" لحين تأكيد الاستلام.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setDispatchBusy(false);
    }
  };

  const openReceiveDrawer = (trf: StockTransferRecord): void => {
    const initial: Record<string, number> = {};
    for (const line of trf.items) {
      initial[line.item_id] = line.dispatched_quantity_base_units;
    }
    setReceivedMap(initial);
    setReceiveNotes('تم الاستلام والفحص بالمخزن المستلم');
    setReceiveTransfer(trf);
  };

  const handleConfirmReceive = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!receiveTransfer) return;
    setReceiveBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.transfer.confirmReceive',
        payload: {
          transfer_id: receiveTransfer.transfer_id,
          received_items: receiveTransfer.items.map((l) => ({
            item_id: l.item_id,
            received_quantity_base_units: receivedMap[l.item_id] ?? l.dispatched_quantity_base_units,
          })),
          notes: receiveNotes.trim() || undefined,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setReceiveTransfer(null);
      props.notify('success', 'تم تأكيد استلام التحويل وإضافة الكميات إلى مخزن الوجهة.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setReceiveBusy(false);
    }
  };

  const handleRecordWaste = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const qty = Number.parseInt(wasteQty, 10);
    if (!Number.isInteger(qty) || qty <= 0) return;
    setWasteBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.stock.recordWaste',
        payload: {
          warehouse_id: wasteWhId,
          item_id: wasteItemId,
          qty_base_units: qty,
          reason: wasteReason.trim() || 'هالك مخزني',
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setWasteOpen(false);
      props.notify('success', 'تم خصم التالف / الهالك من المخزن وتسجيل الحركة.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setWasteBusy(false);
    }
  };

  const openReconcileDrawer = (whId?: string): void => {
    const targetWh = whId ?? props.bootstrap.warehouses[0]?.id ?? '';
    setReconcileWhId(targetWh);
    const counts: Record<string, number> = {};
    for (const item of matrix.items) {
      const cell = item.by_warehouse.find((c) => c.warehouse_id === targetWh);
      counts[item.item_id] = cell?.on_hand_base_units ?? 0;
    }
    setCountedQuantities(counts);
    setReconcileOpen(true);
  };

  const handleExecuteReconcile = async (approval: ManagerPinApproval): Promise<void> => {
    setReconcileBusy(true);
    try {
      const lines = matrix.items.map((item) => ({
        item_id: item.item_id,
        counted_qty_base_units: countedQuantities[item.item_id] ?? 0,
      }));
      if (lines.length === 0) {
        throw new Error('لا توجد أصناف للجرد.');
      }
      await callKernelAction({
        action: 'inventory.stock.reconcile',
        payload: {
          warehouse_id: reconcileWhId,
          counted_lines: lines,
          approved_by_user_id: approval.approverUserId,
          counted_by: props.user.id,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
        overrideByUserId: approval.approverUserId,
        managerPin: approval.pin,
        reason: approval.reason,
      });
      setReconcilePinOpen(false);
      setReconcileOpen(false);
      props.notify('success', 'تم اعتماد الجرد الفعلي وتسوية فروق المخزون بنجاح.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setReconcileBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="المخازن والفروع والتحويلات (NexStock)"
        subtitle="مراقبة الرصيد الفعلي في كل فرع ومخزن، التحويل بخطوتين (إرسال ← استلام)، وتسجيل الهالك والجرد"
        actions={
          <>
            <button
              type="button"
              disabled={matrix.items.length === 0}
              onClick={() => openReconcileDrawer()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <ClipboardCheck className="h-4 w-4" />
              <span>جرد وتسوية</span>
            </button>
            <button
              type="button"
              disabled={matrix.items.length === 0}
              onClick={() => {
                setWasteWhId(props.bootstrap.warehouses[0]?.id ?? '');
                setWasteItemId(matrix.items[0]?.item_id ?? '');
                setWasteOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4" />
              <span>تسجيل تالف / هالك</span>
            </button>
            <button
              type="button"
              disabled={matrix.items.length === 0 || props.bootstrap.warehouses.length < 2}
              onClick={handleOpenDispatch}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-40"
            >
              <ArrowLeftRight className="h-4 w-4" />
              <span>تحويل بين المخازن</span>
            </button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="إجمالي المخازن النشطة"
          value={formatNumber(matrix.warehouses.length)}
          icon={<Boxes className="h-5 w-5" />}
          tone="info"
        />
        <StatCard
          label="أصناف منخفضة الرصيد"
          value={formatNumber(matrix.low_stock_item_count)}
          icon={<Truck className="h-5 w-5" />}
          tone={matrix.low_stock_item_count > 0 ? 'warning' : 'success'}
        />
        <StatCard
          label="تحويلات قيد الشحن (بالطريق)"
          value={formatNumber(matrix.in_transit_transfers_count)}
          icon={<ArrowLeftRight className="h-5 w-5" />}
          tone={matrix.in_transit_transfers_count > 0 ? 'warning' : 'neutral'}
        />
      </div>

      {/* Stock Matrix Filter & Table */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 min-w-[220px]">
            <Search className="h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث في مصفوفة الفروع بالاسم أو SKU أو الباركود..."
              className="w-full bg-transparent text-xs outline-none"
            />
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={lowStockOnly}
              onChange={(e) => setLowStockOnly(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span>إظهار النواقص فقط</span>
          </label>
        </div>
      </Card>

      {items.length === 0 ? (
        <EmptyState
          icon={<Boxes className="h-6 w-6" />}
          title="لا توجد أصناف بالمخازن"
          description="أضف منتجات أو سجّل فاتورة شراء لتظهر أرصدة كل الفروع هنا."
          action={
            <button
              type="button"
              onClick={() => props.onNavigate('catalog')}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
            >
              إضافة منتجات
            </button>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">الصنف</th>
                  <th className="px-4 py-3 font-semibold">SKU</th>
                  {matrix.warehouses.map((wh) => (
                    <th key={wh.warehouse_id} className="px-4 py-3 font-semibold">
                      <div>{wh.warehouse_name}</div>
                      <div className="text-[10px] font-normal text-slate-400">{wh.branch_name}</div>
                    </th>
                  ))}
                  <th className="px-4 py-3 font-semibold">الإجمالي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => (
                  <tr key={item.item_id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-bold text-slate-900">{item.name}</td>
                    <td className="px-4 py-3 text-slate-500 tabular-nums">{item.sku}</td>
                    {matrix.warehouses.map((wh) => {
                      const cell = item.by_warehouse.find(
                        (c) => c.warehouse_id === wh.warehouse_id,
                      );
                      const qty = cell?.on_hand_base_units ?? 0;
                      const transit = cell?.in_transit_in_base_units ?? 0;
                      return (
                        <td key={wh.warehouse_id} className="px-4 py-3 tabular-nums">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-bold ${
                                cell?.is_low_stock
                                  ? 'text-amber-700'
                                  : qty <= 0
                                    ? 'text-rose-600'
                                    : 'text-slate-900'
                              }`}
                            >
                              {qty}
                            </span>
                            {transit > 0 ? (
                              <Badge tone="info">+{transit} بالطريق</Badge>
                            ) : null}
                          </div>
                        </td>
                      );
                    })}
                    <td className="px-4 py-3 font-extrabold text-indigo-700 tabular-nums">
                      {item.total_on_hand_base_units}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Transfers Tracking Table */}
      <Card className="overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="text-sm font-bold text-slate-900">
            حركة التحويلات المخزنية بين الفروع والمخازن
          </h3>
        </div>
        {props.bootstrap.transfers.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            لا توجد تحويلات مخزنية مسجلة حتى الآن.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">التاريخ</th>
                  <th className="px-4 py-3 font-semibold">من مخزن</th>
                  <th className="px-4 py-3 font-semibold">إلى مخزن</th>
                  <th className="px-4 py-3 font-semibold">الأصناف</th>
                  <th className="px-4 py-3 font-semibold">الحالة</th>
                  <th className="px-4 py-3 font-semibold">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.bootstrap.transfers.map((trf) => (
                  <tr key={trf.transfer_id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-slate-600">{formatDateTime(trf.dispatched_at)}</td>
                    <td className="px-4 py-3 font-semibold text-slate-800">
                      {whNameMap.get(trf.from_warehouse_id) ?? trf.from_warehouse_id}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-800">
                      {whNameMap.get(trf.to_warehouse_id) ?? trf.to_warehouse_id}
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {trf.items
                        .map(
                          (l) =>
                            `${itemNameMap.get(l.item_id) ?? l.item_id} (${l.dispatched_quantity_base_units})`,
                        )
                        .join('، ')}
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={
                          trf.status === 'received'
                            ? 'success'
                            : trf.status === 'received_with_variance'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {TRANSFER_STATUS_AR[trf.status] ?? trf.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      {trf.status === 'in_transit' ? (
                        <button
                          type="button"
                          onClick={() => openReceiveDrawer(trf)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>تأكيد الاستلام</span>
                        </button>
                      ) : (
                        <span className="text-slate-400">مكتمل</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Transfer Dispatch Drawer */}
      <Drawer
        open={dispatchOpen}
        title="إرسال تحويل مخزني جديد (الخطوة 1 من 2)"
        subtitle="يخصم الكمية فوراً من المخزن المرسل ويسجلها بالطريق لحين تأكيد الاستلام"
        onClose={() => setDispatchOpen(false)}
        wide
      >
        <form
          onSubmit={(e) => {
            void handleDispatchSubmit(e);
          }}
          className="space-y-4 text-xs"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">من مخزن</label>
              <select
                value={fromWhId}
                onChange={(e) => setFromWhId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
              >
                {props.bootstrap.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.branch_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">إلى مخزن</label>
              <select
                value={toWhId}
                onChange={(e) => setToWhId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
              >
                {props.bootstrap.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.branch_name})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800">الأصناف المحوّلة</span>
              <button
                type="button"
                onClick={() =>
                  setDispatchLines((prev) => [
                    ...prev,
                    { itemId: matrix.items[0]?.item_id ?? '', qty: 1 },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-bold text-indigo-700"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>إضافة صنف</span>
              </button>
            </div>

            {dispatchLines.map((line, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <select
                  value={line.itemId}
                  onChange={(e) =>
                    setDispatchLines((prev) =>
                      prev.map((l, i) => (i === idx ? { ...l, itemId: e.target.value } : l)),
                    )
                  }
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                >
                  {matrix.items.map((it) => {
                    const whStock =
                      it.by_warehouse.find((c) => c.warehouse_id === fromWhId)?.on_hand_base_units ??
                      0;
                    return (
                      <option key={it.item_id} value={it.item_id}>
                        {it.name} (متاح: {whStock})
                      </option>
                    );
                  })}
                </select>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={line.qty}
                  onChange={(e) =>
                    setDispatchLines((prev) =>
                      prev.map((l, i) =>
                        i === idx
                          ? { ...l, qty: Math.max(1, Number.parseInt(e.target.value || '1', 10) || 1) }
                          : l,
                      ),
                    )
                  }
                  className="w-24 rounded-lg border border-slate-300 px-3 py-2 font-bold tabular-nums"
                />
                {dispatchLines.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setDispatchLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-lg p-2 text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">ملاحظات الشحنة</label>
            <input
              type="text"
              value={dispatchNotes}
              onChange={(e) => setDispatchNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setDispatchOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={dispatchBusy || fromWhId === toWhId}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white disabled:opacity-50"
            >
              {dispatchBusy ? 'جاري الإرسال...' : 'صرف وإرسال التحويل'}
            </button>
          </div>
        </form>
      </Drawer>

      {/* Confirm Receive Transfer Drawer */}
      <Drawer
        open={receiveTransfer !== null}
        title="تأكيد استلام التحويل المخزني (الخطوة 2 من 2)"
        subtitle="تحقق من الكميات المستلمة فعلياً لإضافتها إلى رصيد المخزن"
        onClose={() => setReceiveTransfer(null)}
      >
        {receiveTransfer ? (
          <form
            onSubmit={(e) => {
              void handleConfirmReceive(e);
            }}
            className="space-y-4 text-xs"
          >
            <div className="space-y-2.5">
              {receiveTransfer.items.map((line) => (
                <div
                  key={line.item_id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"
                >
                  <div>
                    <div className="font-bold text-slate-900">
                      {itemNameMap.get(line.item_id) ?? line.item_id}
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      مرسَل: {line.dispatched_quantity_base_units}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-slate-600">المستلم فعلياً:</span>
                    <input
                      type="number"
                      min="0"
                      max={line.dispatched_quantity_base_units}
                      value={receivedMap[line.item_id] ?? line.dispatched_quantity_base_units}
                      onChange={(e) => {
                        const val = Math.max(
                          0,
                          Math.min(
                            line.dispatched_quantity_base_units,
                            Number.parseInt(e.target.value || '0', 10) || 0,
                          ),
                        );
                        setReceivedMap((prev) => ({ ...prev, [line.item_id]: val }));
                      }}
                      className="w-20 rounded-lg border border-slate-300 px-2.5 py-1.5 text-center font-bold tabular-nums"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">ملاحظات الاستلام</label>
              <input
                type="text"
                value={receiveNotes}
                onChange={(e) => setReceiveNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReceiveTransfer(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={receiveBusy}
                className="rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {receiveBusy ? 'جاري الترحيل...' : 'تأكيد وإضافة للمخزن'}
              </button>
            </div>
          </form>
        ) : null}
      </Drawer>

      {/* Record Waste Drawer */}
      <Drawer
        open={wasteOpen}
        title="تسجيل هالك أو تالف مخزني"
        subtitle="يخصم الكمية التالفة من المخزن ويحفظ التكلفة بسجل الحركات"
        onClose={() => setWasteOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleRecordWaste(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-slate-700">المخزن</label>
            <select
              value={wasteWhId}
              onChange={(e) => setWasteWhId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
            >
              {props.bootstrap.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.branch_name})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">الصنف</label>
            <select
              value={wasteItemId}
              onChange={(e) => setWasteItemId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
            >
              {matrix.items.map((it) => (
                <option key={it.item_id} value={it.item_id}>
                  {it.name} ({it.sku})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">الكمية التالفة</label>
            <input
              type="number"
              min="1"
              step="1"
              value={wasteQty}
              onChange={(e) => setWasteQty(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-bold tabular-nums"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">سبب الإتلاف</label>
            <input
              type="text"
              value={wasteReason}
              onChange={(e) => setWasteReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setWasteOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={wasteBusy}
              className="rounded-lg bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {wasteBusy ? 'جاري التسجيل...' : 'تسجيل الهالك'}
            </button>
          </div>
        </form>
      </Drawer>

      {/* Stock Count & Reconcile Drawer */}
      <Drawer
        open={reconcileOpen}
        title="جرد فعلي وتسوية المخزن"
        subtitle="أدخل الكمية الفعلية على الأرفف لمطابقتها مع الرصيد الدفتري"
        onClose={() => setReconcileOpen(false)}
        wide
      >
        <div className="space-y-4 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-slate-700">اختر المخزن المجرود</label>
            <select
              value={reconcileWhId}
              onChange={(e) => openReconcileDrawer(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
            >
              {props.bootstrap.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.branch_name})
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="w-full text-right">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-2 font-semibold">الصنف</th>
                  <th className="px-3 py-2 font-semibold">بالنظام</th>
                  <th className="px-3 py-2 font-semibold">العدّ الفعلي</th>
                  <th className="px-3 py-2 font-semibold">الفرق</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matrix.items.map((it) => {
                  const sysQty =
                    it.by_warehouse.find((c) => c.warehouse_id === reconcileWhId)
                      ?.on_hand_base_units ?? 0;
                  const counted = countedQuantities[it.item_id] ?? sysQty;
                  const diff = counted - sysQty;
                  return (
                    <tr key={it.item_id}>
                      <td className="px-3 py-2 font-bold text-slate-900">{it.name}</td>
                      <td className="px-3 py-2 text-slate-600 tabular-nums">{sysQty}</td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={counted}
                          onChange={(e) => {
                            const v = Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0);
                            setCountedQuantities((prev) => ({ ...prev, [it.item_id]: v }));
                          }}
                          className="w-20 rounded-md border border-slate-300 px-2 py-1 text-center font-bold tabular-nums"
                        />
                      </td>
                      <td className="px-3 py-2 font-bold tabular-nums">
                        <span
                          className={
                            diff === 0
                              ? 'text-slate-400'
                              : diff > 0
                                ? 'text-emerald-600'
                                : 'text-rose-600'
                          }
                        >
                          {diff > 0 ? `+${diff}` : diff}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setReconcileOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={() => setReconcilePinOpen(true)}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white hover:bg-indigo-700"
            >
              اعتماد الجرد وتسوية الفروق بـ PIN
            </button>
          </div>
        </div>
      </Drawer>

      <ManagerPinModal
        open={reconcilePinOpen}
        title="اعتماد الجرد المخزني"
        description="تسوية فروق الجرد وإعادة احتساب متوسط التكلفة يتطلب موافقة + PIN المدير أو المالك."
        users={props.bootstrap.users}
        defaultReason="اعتماد جرد مخزني فعلي"
        busy={reconcileBusy}
        onCancel={() => setReconcilePinOpen(false)}
        onConfirm={handleExecuteReconcile}
      />
    </div>
  );
}
