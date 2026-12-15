import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bike,
  CheckCircle2,
  FileText,
  Printer,
  RefreshCw,
  RotateCcw,
  Wallet,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { PrintPortal, type PrintJobSpec } from '../components/PrintPortal';
import {
  ActivityTimeline,
  Badge,
  Button,
  Card,
  ConnectionsBar,
  DataTable,
  Drawer,
  EmptyState,
  FilterBar,
  PageHeader,
  type BadgeTone,
  type DataTableColumn,
} from '../components/UiPrimitives';
import {
  apiGet,
  callKernelAction,
  fetchDeliveryCustodyApi,
  fetchDocumentContext,
  mapDocumentTimelineToEntries,
} from '../lib/api';
import { isBootstrapPluginEnabled } from '../lib/uxHelpers';
import {
  ORDER_STATUS_AR,
  ORDER_TYPE_AR,
  PAYMENT_METHOD_AR,
  formatDateTime,
  formatEgp,
  formatPiastersInput,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AuthUser,
  BootstrapData,
  DocumentContextResponse,
  NavRoute,
  OrderRecord,
} from '../lib/types';

function safeStr(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return fallback;
}

function orderStatusTone(status: string): BadgeTone {
  if (status === 'completed') return 'success';
  if (status === 'refunded' || status.startsWith('voided')) return 'danger';
  if (status === 'open' || status === 'on_hold' || status === 'partially_paid') return 'warning';
  return 'neutral';
}

export function OrdersPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  selectedRecordId?: string;
  onSelectRecord?: (id: string | undefined, label?: string) => void;
  onRefresh: () => Promise<void>;
  onNavigate: (target: NavRoute | `/${string}`) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const kitchenEnabled = isBootstrapPluginEnabled(props.bootstrap, 'nexcore.plugin.nexkitchen');
  const [ordersTab, setOrdersTab] = useState<'orders' | 'delivery'>('orders');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [printJob, setPrintJob] = useState<PrintJobSpec | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);

  // Phase 10: Delivery COD Custody & Aggregator Settlement (gated on NexKitchen)
  const [custodyData, setCustodyData] = useState<
    Awaited<ReturnType<typeof fetchDeliveryCustodyApi>> | null
  >(null);
  const [custodyLoading, setCustodyLoading] = useState<boolean>(false);
  const [assignOrderId, setAssignOrderId] = useState<string>('');
  const [assignCourierId, setAssignCourierId] = useState<string>('');
  const [settleBusy, setSettleBusy] = useState<boolean>(false);
  const [shortageCustody, setShortageCustody] = useState<{
    shift_id: string;
    courier_user_id: string;
    order_id: string;
    order_number: string;
    max_amount: number;
  } | null>(null);
  const [shortageAmountEgp, setShortageAmountEgp] = useState<string>('');
  const [shortageReason, setShortageReason] = useState<string>('عجز تحصيل دليفري');
  const [aggName, setAggName] = useState<string>('Talabat');
  const [aggGrossEgp, setAggGrossEgp] = useState<string>('');
  const [aggCommEgp, setAggCommEgp] = useState<string>('');
  const [aggRef, setAggRef] = useState<string>('');
  const [aggDestRole, setAggDestRole] = useState<'bank_card_pos' | 'main_safe'>('bank_card_pos');
  const [aggBusy, setAggBusy] = useState<boolean>(false);

  // Document Context (Connections + Activity Timeline)
  const [docContext, setDocContext] = useState<DocumentContextResponse | null>(null);
  const [contextLoading, setContextLoading] = useState<boolean>(false);
  const [contextError, setContextError] = useState<string | null>(null);

  // Refund & Void Open Order drawer subform
  const [refundAmountEgp, setRefundAmountEgp] = useState<string>('');
  const [refundRestock, setRefundRestock] = useState<boolean>(true);
  const [refundReason, setRefundReason] = useState<string>('مرتجع عميل بالفاتورة');
  const [pinModalOpen, setPinModalOpen] = useState<boolean>(false);
  const [refundBusy, setRefundBusy] = useState<boolean>(false);
  const [voidReason, setVoidReason] = useState<string>('');
  const [voidBusy, setVoidBusy] = useState<boolean>(false);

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
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOrders();
  }, [activeBranchId]);

  const loadDeliveryCustody = async (): Promise<void> => {
    if (!kitchenEnabled) return;
    setCustodyLoading(true);
    try {
      const data = await fetchDeliveryCustodyApi(activeBranchId);
      setCustodyData(data);
      if (!assignCourierId && data.couriers[0]) {
        setAssignCourierId(data.couriers[0].id);
      }
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCustodyLoading(false);
    }
  };

  useEffect(() => {
    if (!kitchenEnabled && ordersTab === 'delivery') {
      setOrdersTab('orders');
      return;
    }
    if (kitchenEnabled && ordersTab === 'delivery') {
      void loadDeliveryCustody();
    }
  }, [kitchenEnabled, ordersTab, activeBranchId]);

  const handleAssignCourier = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!assignOrderId || !assignCourierId) return;
    setSettleBusy(true);
    try {
      await callKernelAction({
        action: 'pos.delivery.assignCourier',
        payload: {
          order_id: assignOrderId,
          courier_user_id: assignCourierId,
          delivery_status: 'out_for_delivery',
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setAssignOrderId('');
      props.notify('success', tx('تم تسليم الطلب للمندوب وتسجيل العهدة.', 'Order assigned to courier.'));
      await Promise.all([loadDeliveryCustody(), loadOrders(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSettleBusy(false);
    }
  };

  const handleSettleCourierOrder = async (row: Record<string, unknown>): Promise<void> => {
    const orderId = safeStr(row['order_id']);
    const shiftId = safeStr(row['shift_id']);
    const courierId = safeStr(row['courier_user_id']);
    const amountPiasters = Number(row['amount_piasters'] ?? 0);
    const matchedOrder = orders.find((o) => o.id === orderId);
    const paymentId =
      (typeof row['cod_payment_id'] === 'string' && row['cod_payment_id']) ||
      matchedOrder?.payments.find((p) => p.payment_method === 'cod' && p.payment_kind === 'sale')
        ?.id;
    if (!paymentId || !shiftId || !courierId || amountPiasters <= 0) {
      props.notify(
        'error',
        tx('لا يوجد تحصيل نقدي (COD) مفتوح لهذا الطلب.', 'No open COD payment found for order.'),
      );
      return;
    }
    setSettleBusy(true);
    try {
      await callKernelAction({
        action: 'pos.delivery.settleCourier',
        payload: {
          shift_id: shiftId,
          courier_user_id: courierId,
          settlements: [
            {
              payment_id: paymentId,
              collected_amount_piasters: amountPiasters,
              tender_method: 'cod',
            },
          ],
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم توريد عهدة المندوب للخزنة.', 'Courier COD settled cleanly.'));
      await Promise.all([loadDeliveryCustody(), loadOrders(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSettleBusy(false);
    }
  };

  const handleRecordCourierShortage = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!shortageCustody) return;
    const amt = parseEgpToPiasters(shortageAmountEgp);
    if (amt <= 0) return;
    setSettleBusy(true);
    try {
      await callKernelAction({
        action: 'pos.delivery.recordShortage',
        payload: {
          shift_id: shortageCustody.shift_id,
          courier_user_id: shortageCustody.courier_user_id,
          order_id: shortageCustody.order_id,
          amount_piasters: amt,
          manager_user_id: props.user.id,
          reason: shortageReason.trim() || 'عجز تحصيل دليفري',
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setShortageCustody(null);
      setShortageAmountEgp('');
      props.notify('success', tx('تم تسجيل العجز على المندوب.', 'Courier shortage recorded.'));
      await Promise.all([loadDeliveryCustody(), loadOrders(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSettleBusy(false);
    }
  };

  const handleReconcileAggregator = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const gross = parseEgpToPiasters(aggGrossEgp);
    const comm = parseEgpToPiasters(aggCommEgp);
    if (gross <= 0 || !aggRef.trim()) return;
    setAggBusy(true);
    try {
      await callKernelAction({
        action: 'pos.aggregator.reconcile',
        payload: {
          branch_id: activeBranchId,
          aggregator_name: aggName.trim() || 'Talabat',
          gross_piasters: gross,
          commission_piasters: comm,
          reference: aggRef.trim(),
          settled_to_account_role: aggDestRole,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setAggGrossEgp('');
      setAggCommEgp('');
      setAggRef('');
      props.notify('success', tx('تمت تسوية شركة التوصيل وترحيل العمولة.', 'Aggregator payout reconciled.'));
      await Promise.all([loadDeliveryCustody(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setAggBusy(false);
    }
  };

  const hydrateOrderSelection = (order: OrderRecord): void => {
    setSelectedOrder(order);
    setRefundAmountEgp(formatPiastersInput(order.total_piasters + order.rounding_piasters));
    setRefundRestock(true);
    setRefundReason('مرتجع عميل بالفاتورة');
  };

  // Sync URL deep-link (/orders/:id) with selectedOrder
  useEffect(() => {
    if (!props.selectedRecordId) {
      setSelectedOrder(null);
      return;
    }
    const matched = orders.find((o) => o.id === props.selectedRecordId);
    if (matched) {
      hydrateOrderSelection(matched);
    }
  }, [props.selectedRecordId, orders]);

  useEffect(() => {
    if (!selectedOrder) {
      setDocContext(null);
      setContextError(null);
      return;
    }
    let cancelled = false;
    setContextLoading(true);
    setContextError(null);
    void (async () => {
      try {
        const ctx = await fetchDocumentContext('order', selectedOrder.id);
        if (!cancelled) {
          setDocContext(ctx);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setDocContext(null);
          setContextError(translateErrorAr(err instanceof Error ? err.message : String(err)));
        }
      } finally {
        if (!cancelled) setContextLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedOrder?.id]);

  const openOrderDrawer = (order: OrderRecord): void => {
    hydrateOrderSelection(order);
    props.onSelectRecord?.(order.id, order.order_number);
  };

  const closeOrderDrawer = (): void => {
    setSelectedOrder(null);
    props.onSelectRecord?.(undefined);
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

  const statusCounts = useMemo(() => {
    let completed = 0;
    let refunded = 0;
    let open = 0;
    for (const o of orders) {
      if (o.status === 'completed') completed += 1;
      else if (o.status === 'refunded') refunded += 1;
      else if (o.status === 'open') open += 1;
    }
    return { all: orders.length, completed, refunded, open };
  }, [orders]);

  const filtered = useMemo(() => {
    return orders.filter((o) => {
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        o.order_number.toLowerCase().includes(q) ||
        (o.customer_name ?? '').toLowerCase().includes(q) ||
        (o.customer_phone ?? '').includes(q)
      );
    });
  }, [orders, statusFilter, search]);

  const columns: DataTableColumn<OrderRecord>[] = [
    {
      key: 'order_number',
      header: 'رقم الفاتورة',
      sortable: true,
      sortValue: (o) => o.order_number,
      render: (ord) => (
        <span className="font-bold text-[var(--ink-primary)] tabular-nums">{ord.order_number}</span>
      ),
    },
    {
      key: 'created_at',
      header: 'التاريخ والوقت',
      sortable: true,
      sortValue: (o) => o.completed_at ?? o.created_at,
      render: (ord) => (
        <span className="text-[var(--ink-secondary)]">
          {formatDateTime(ord.completed_at ?? ord.created_at)}
        </span>
      ),
    },
    {
      key: 'customer_name',
      header: 'العميل',
      sortable: true,
      sortValue: (o) => o.customer_name ?? '',
      render: (ord) => (
        <span className="font-medium text-[var(--ink-primary)]">
          {ord.customer_name ?? 'عميل عابر'}
        </span>
      ),
    },
    {
      key: 'order_type',
      header: 'النوع',
      render: (ord) => (
        <span className="text-[var(--ink-secondary)]">
          {ORDER_TYPE_AR[ord.order_type] ?? ord.order_type}
        </span>
      ),
    },
    {
      key: 'cashier_name',
      header: 'الكاشير',
      render: (ord) => <span className="text-[var(--ink-secondary)]">{ord.cashier_name ?? '—'}</span>,
    },
    {
      key: 'total_piasters',
      header: 'الإجمالي',
      numeric: true,
      sortable: true,
      sortValue: (o) => o.total_piasters,
      render: (ord) => (
        <span className="font-extrabold text-[var(--ink-primary)]">
          {formatEgp(ord.total_piasters)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'الحالة',
      render: (ord) => (
        <Badge tone={orderStatusTone(ord.status)}>
          {ORDER_STATUS_AR[ord.status] ?? ord.status}
        </Badge>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('ordersTitle')}
        subtitle={tx('فواتير الفرع والمدفوعات والمرتجعات المعتمدة', 'Branch invoices, payments, and approved returns')}
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void loadOrders();
              if (kitchenEnabled && ordersTab === 'delivery') {
                void loadDeliveryCustody();
              }
            }}
            icon={
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading || custodyLoading ? 'animate-spin' : ''}`}
              />
            }
          >
            {t('refresh')}
          </Button>
        }
      />

      {kitchenEnabled ? (
        <div className="flex flex-wrap gap-2 border-b border-[var(--outline-subtle)] pb-3">
          <Button
            type="button"
            variant={ordersTab === 'orders' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setOrdersTab('orders')}
            icon={<FileText className="h-4 w-4" aria-hidden="true" />}
          >
            {tx('سجل الفواتير', 'All Orders')}
          </Button>
          <Button
            type="button"
            variant={ordersTab === 'delivery' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setOrdersTab('delivery')}
            icon={<Bike className="h-4 w-4" aria-hidden="true" />}
          >
            {tx('المناديب والتطبيقات', 'Couriers & Apps')}
          </Button>
        </div>
      ) : null}

      {ordersTab === 'delivery' && kitchenEnabled ? (
        <div className="space-y-6">
          <div className="grid gap-6 xl:grid-cols-2">
            {/* Courier Assign & COD Custodies */}
            <Card className="space-y-4 p-5 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('عهد مناديب الدليفري (COD)', 'Courier COD Custodies')}
                  </h3>
                  <p className="text-[var(--ink-muted)]">
                    {tx('تسليم الطلبات وتحصيل الكاش أو تسجيل العجز', 'Assign delivery orders, settle COD, or record shortages')}
                  </p>
                </div>
                <Bike className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              </div>

              <form
                onSubmit={(e) => {
                  void handleAssignCourier(e);
                }}
                className="flex flex-wrap items-end gap-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3"
              >
                <div className="flex-1 min-w-[140px]">
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('طلب دليفري', 'Delivery Order')}
                  </label>
                  <select
                    value={assignOrderId}
                    onChange={(e) => setAssignOrderId(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold"
                  >
                    <option value="">{tx('اختر طلب...', 'Select order...')}</option>
                    {orders
                      .filter((o) => o.order_type === 'delivery' && o.status !== 'refunded')
                      .map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.order_number} — {formatEgp(o.total_piasters)}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="flex-1 min-w-[140px]">
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('المندوب', 'Courier')}
                  </label>
                  <select
                    value={assignCourierId}
                    onChange={(e) => setAssignCourierId(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold"
                  >
                    {(custodyData?.couriers ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <Button type="submit" variant="primary" size="sm" loading={settleBusy}>
                  {tx('تسليم للمندوب', 'Assign Courier')}
                </Button>
              </form>

              <div className="space-y-2">
                {(custodyData?.open_custodies ?? []).length === 0 ? (
                  <p className="text-[var(--ink-muted)]">
                    {tx('لا توجد عهد مفتوحة حالياً.', 'No courier custodies found.')}
                  </p>
                ) : (
                  (custodyData?.open_custodies ?? []).map((row) => {
                    const isSettled = Boolean(row['handed_over_at']);
                    return (
                      <div
                        key={String(row['id'])}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] p-3"
                      >
                        <div>
                          <div className="font-bold text-[var(--ink-primary)]">
                            {safeStr(row['order_number'] ?? row['order_id'])} ·{' '}
                            {safeStr(row['courier_name'])}
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                            {tx('المبلغ', 'Amount')}: {formatEgp(Number(row['amount_piasters'] ?? 0))}
                          </div>
                        </div>
                        {isSettled ? (
                          <Badge tone="success">
                            <CheckCircle2 className="mr-1 inline h-3 w-3" aria-hidden="true" />
                            {tx('مسددة', 'Settled')}
                          </Badge>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              disabled={settleBusy}
                              onClick={() => void handleSettleCourierOrder(row)}
                            >
                              {tx('توريد COD', 'Settle COD')}
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={settleBusy}
                              onClick={() => {
                                setShortageCustody({
                                  shift_id: safeStr(row['shift_id']),
                                  courier_user_id: safeStr(row['courier_user_id']),
                                  order_id: safeStr(row['order_id']),
                                  order_number: safeStr(row['order_number']),
                                  max_amount: Number(row['amount_piasters'] ?? 0),
                                });
                                setShortageAmountEgp('');
                              }}
                              icon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
                            >
                              {tx('عجز', 'Shortage')}
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {shortageCustody ? (
                <form
                  onSubmit={(e) => {
                    void handleRecordCourierShortage(e);
                  }}
                  className="space-y-2 rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3"
                >
                  <div className="font-bold text-[var(--tone-warning-ink)]">
                    {tx('تسجيل عجز مندوب على طلب', 'Record Shortage for')}{' '}
                    {shortageCustody.order_number}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={shortageAmountEgp}
                      onChange={(e) => setShortageAmountEgp(e.target.value)}
                      placeholder={tx('مبلغ العجز (ج.م)', 'Shortage (EGP)')}
                      className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
                      required
                    />
                    <input
                      type="text"
                      value={shortageReason}
                      onChange={(e) => setShortageReason(e.target.value)}
                      placeholder={tx('السبب', 'Reason')}
                      className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setShortageCustody(null)}
                    >
                      {tx('إلغاء', 'Cancel')}
                    </Button>
                    <Button type="submit" variant="primary" size="sm" loading={settleBusy}>
                      {tx('حفظ العجز', 'Save Shortage')}
                    </Button>
                  </div>
                </form>
              ) : null}
            </Card>

            {/* Aggregator Settlement Reconciliation */}
            <Card className="space-y-4 p-5 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('تسويات شركات وتطبيقات التوصيل', 'Delivery Aggregator Settlements')}
                  </h3>
                  <p className="text-[var(--ink-muted)]">
                    {tx('مطابقة إجمالي طلبات التطبيق وعمولة المنصة وصافي البنك', 'Reconcile gross aggregator sales, commission, and net bank payout')}
                  </p>
                </div>
                <Wallet className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              </div>

              {(custodyData?.pending_aggregator_orders ?? []).length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {(custodyData?.pending_aggregator_orders ?? []).map((pend) => (
                    <Badge key={String(pend['aggregator_name'])} tone="warning">
                      {String(pend['aggregator_name'])}: {Number(pend['order_count'] ?? 0)}{' '}
                      {tx('طلبات', 'orders')} ·{' '}
                      {formatEgp(Number(pend['gross_piasters'] ?? 0))}
                    </Badge>
                  ))}
                </div>
              ) : null}

              <form
                onSubmit={(e) => {
                  void handleReconcileAggregator(e);
                }}
                className="space-y-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3"
              >
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('التطبيق', 'Aggregator')}
                    </label>
                    <input
                      type="text"
                      value={aggName}
                      onChange={(e) => setAggName(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('رقم المرجع', 'Reference')}
                    </label>
                    <input
                      type="text"
                      value={aggRef}
                      onChange={(e) => setAggRef(e.target.value)}
                      placeholder="AGG-2026-01"
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-mono"
                      required
                    />
                  </div>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('الإجمالي (ج.م)', 'Gross (EGP)')}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={aggGrossEgp}
                      onChange={(e) => setAggGrossEgp(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('العمولة (ج.م)', 'Commission (EGP)')}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={aggCommEgp}
                      onChange={(e) => setAggCommEgp(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('حساب التحصيل', 'Deposit Account')}
                    </label>
                    <select
                      value={aggDestRole}
                      onChange={(e) =>
                        setAggDestRole(e.target.value as 'bank_card_pos' | 'main_safe')
                      }
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold"
                    >
                      <option value="bank_card_pos">{tx('حساب البنك', 'Bank Account')}</option>
                      <option value="main_safe">{tx('الخزنة الرئيسية', 'Main Safe')}</option>
                    </select>
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button type="submit" variant="primary" size="sm" loading={aggBusy}>
                    {tx('ترحيل التسوية', 'Reconcile Payout')}
                  </Button>
                </div>
              </form>

              <div className="space-y-2">
                {(custodyData?.aggregator_settlements ?? []).map((stl) => (
                  <div
                    key={String(stl['id'])}
                    className="flex items-center justify-between rounded-[var(--radius-card)] border border-[var(--outline-subtle)] p-2.5"
                  >
                    <div>
                      <div className="font-bold text-[var(--ink-primary)]">
                        {String(stl['aggregator_name'])} · {String(stl['reference'])}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                        {tx('إجمالي', 'Gross')}: {formatEgp(Number(stl['gross_piasters'] ?? 0))} ·{' '}
                        {tx('عمولة', 'Fee')}: {formatEgp(Number(stl['commission_piasters'] ?? 0))}
                      </div>
                    </div>
                    <Badge tone="success">
                      {tx('صافي', 'Net')}: {formatEgp(Number(stl['net_piasters'] ?? 0))}
                    </Badge>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
      ) : (
        <>
          <FilterBar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="بحث برقم الفاتورة أو اسم/موبايل العميل..."
        activeChip={statusFilter}
        onChipChange={setStatusFilter}
        hasActiveFilters={statusFilter !== 'all'}
        onReset={() => {
          setSearch('');
          setStatusFilter('all');
        }}
        chips={[
          { id: 'all', label: 'الكل', count: statusCounts.all },
          { id: 'completed', label: 'مكتملة', count: statusCounts.completed, tone: 'success' },
          { id: 'refunded', label: 'مرتجعة', count: statusCounts.refunded, tone: 'danger' },
          { id: 'open', label: 'مفتوحة', count: statusCounts.open, tone: 'warning' },
        ]}
      />

      <DataTable
        columns={columns}
        rows={filtered}
        getRowKey={(o) => o.id}
        onRowClick={openOrderDrawer}
        loading={loading && orders.length === 0}
        caption="سجل فواتير المبيعات والمرتجعات"
        emptyState={
          <EmptyState
            icon={<FileText className="h-6 w-6" />}
            title="لا توجد فواتير مطابقة للبحث"
            description="أتمّ أول عملية بيع من الكاشير لتظهر هنا الفاتورة مع قيدها المحاسبي وخصم المخزن."
            action={
              <Button type="button" variant="primary" onClick={() => props.onNavigate('pos')}>
                فتح الكاشير
              </Button>
            }
          />
        }
      />
        </>
      )}

      {/* Invoice Detail, Connections, Timeline & Refund Drawer */}
      <Drawer
        open={selectedOrder !== null}
        title={`${tx('تفاصيل الفاتورة', 'Invoice Details')} ${selectedOrder?.order_number ?? ''}`}
        subtitle={
          selectedOrder
            ? `${formatDateTime(selectedOrder.completed_at ?? selectedOrder.created_at)} · ${
                lang === 'en' ? selectedOrder.status : (ORDER_STATUS_AR[selectedOrder.status] ?? selectedOrder.status)
              }`
            : undefined
        }
        onClose={closeOrderDrawer}
        wide
      >
        {selectedOrder ? (
          <div className="space-y-5 text-xs">
            <div className="grid gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3.5 sm:grid-cols-3">
              <div>
                <span className="text-[var(--ink-muted)]">{tx('العميل:', 'Customer:')}</span>
                <div className="mt-0.5 font-bold text-[var(--ink-primary)]">
                  {selectedOrder.customer_name ?? tx('عميل عابر', 'Walk-in')}
                </div>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">{tx('القناة:', 'Channel:')}</span>
                <div className="mt-0.5 font-bold text-[var(--ink-primary)]">
                  {lang === 'en'
                    ? selectedOrder.order_type
                    : (ORDER_TYPE_AR[selectedOrder.order_type] ?? selectedOrder.order_type)}
                </div>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">{tx('الحالة:', 'Status:')}</span>
                <div className="mt-0.5">
                  <Badge tone={orderStatusTone(selectedOrder.status)}>
                    {lang === 'en'
                      ? selectedOrder.status
                      : (ORDER_STATUS_AR[selectedOrder.status] ?? selectedOrder.status)}
                  </Badge>
                </div>
              </div>
            </div>

            {/* Document Connections */}
            {contextLoading ? (
              <div className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-[var(--ink-muted)]">
                {tx('جارٍ تحميل السجلات المرتبطة...', 'Loading linked records...')}
              </div>
            ) : docContext ? (
              <ConnectionsBar
                connections={docContext.connections}
                onNavigate={(conn) => props.onNavigate(conn.route as `/${string}`)}
              />
            ) : contextError ? (
              <div className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-[var(--ink-muted)]">
                {contextError}
              </div>
            ) : null}

            {/* Items */}
            <div>
              <h4 className="mb-2 font-bold text-[var(--ink-primary)]">{tx('الأصناف', 'Items')}</h4>
              <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--outline-subtle)]">
                <table className={`w-full ${lang === 'en' ? 'text-left' : 'text-right'}`}>
                  <thead className="bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">{tx('الصنف', 'Item')}</th>
                      <th className="px-3 py-2 font-semibold">{tx('الكمية', 'Qty')}</th>
                      <th className="px-3 py-2 font-semibold">{tx('السعر', 'Price')}</th>
                      <th className="px-3 py-2 font-semibold">{tx('الإجمالي', 'Total')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--outline-subtle)]">
                    {selectedOrder.items.map((it) => (
                      <tr key={it.id} className={it.voided_at ? 'line-through opacity-45' : ''}>
                        <td className="px-3 py-2 font-semibold text-[var(--ink-primary)]">
                          <div>{it.item_name}</div>
                          {it.modifiers && it.modifiers.length > 0 ? (
                            <div className="text-[11px] text-[var(--tone-info-ink)]">
                              + {it.modifiers.join('، ')}
                            </div>
                          ) : null}
                          {it.notes ? (
                            <div className="text-[11px] text-[var(--tone-warning-ink)]">
                              * {it.notes}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 tabular-nums">{it.quantity}</td>
                        <td className="px-3 py-2 tabular-nums">
                          {formatEgp(it.unit_price_piasters, lang)}
                        </td>
                        <td className="px-3 py-2 font-bold tabular-nums">
                          {formatEgp(it.line_total_piasters, lang)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Totals Breakdown */}
            <div className="space-y-1.5 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] p-3.5 tabular-nums">
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>{tx('صافي قبل الضريبة:', 'Subtotal:')}</span>
                <span>{formatEgp(selectedOrder.subtotal_piasters, lang)}</span>
              </div>
              {selectedOrder.discount_piasters > 0 ? (
                <div className="flex justify-between text-[var(--tone-danger-ink)]">
                  <span>{tx('الخصم:', 'Discount:')}</span>
                  <span>-{formatEgp(selectedOrder.discount_piasters, lang)}</span>
                </div>
              ) : null}
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>{tx('ضريبة القيمة المضافة:', 'VAT:')}</span>
                <span>{formatEgp(selectedOrder.tax_piasters, lang)}</span>
              </div>
              <div className="flex justify-between border-t border-[var(--outline-subtle)] pt-2 text-sm font-extrabold text-[var(--ink-primary)]">
                <span>{tx('الإجمالي النهائي:', 'Grand Total:')}</span>
                <span>{formatEgp(selectedOrder.total_piasters, lang)}</span>
              </div>
            </div>

            {/* Payments */}
            <div>
              <h4 className="mb-2 font-bold text-[var(--ink-primary)]">{tx('المدفوعات المسجلة', 'Recorded Payments')}</h4>
              <div className="space-y-1.5">
                {selectedOrder.payments.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-[var(--radius-control)] border border-[var(--outline-subtle)] px-3 py-2"
                  >
                    <div className="flex items-center gap-2">
                      <Badge tone={p.payment_kind === 'refund' ? 'danger' : 'success'}>
                        {p.payment_kind === 'refund' ? tx('مرتجع', 'Refund') : tx('تحصيل', 'Sale')}
                      </Badge>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {lang === 'en' ? p.payment_method : (PAYMENT_METHOD_AR[p.payment_method] ?? p.payment_method)}
                      </span>
                    </div>
                    <span className="font-bold text-[var(--ink-primary)] tabular-nums">
                      {formatEgp(p.amount_piasters, lang)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Activity Timeline */}
            {docContext ? (
              <ActivityTimeline entries={mapDocumentTimelineToEntries(docContext.timeline)} />
            ) : null}

            {/* Audited Isolated Print Bar (80mm Customer / Return / Delivery / Kitchen / A4) */}
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const ord = selectedOrder;
                  void callKernelAction({
                    action: 'pos.print.reprint',
                    payload: {
                      order_id: ord.id,
                      job_type: 'customer_receipt',
                      reason: 'إعادة طباعة من سجل الفواتير',
                    },
                    actorId: props.user.id,
                    deviceId: activeDeviceId,
                  }).catch(() => undefined);
                  setPrintJob({
                    templateId:
                      ord.order_type === 'delivery' ? 'thermal_80_delivery' : 'thermal_80_customer',
                    order: {
                      order_number: ord.order_number,
                      order_type: ord.order_type,
                      status: ord.status,
                      created_at: ord.created_at,
                      cashier_name: ord.cashier_name,
                      customer_name: ord.customer_name,
                      customer_phone: ord.customer_phone,
                      subtotal_piasters: ord.subtotal_piasters,
                      discount_piasters: ord.discount_piasters,
                      service_charge_piasters: ord.service_charge_piasters,
                      tax_piasters: ord.tax_piasters,
                      rounding_piasters: ord.rounding_piasters,
                      total_piasters: ord.total_piasters,
                      paid_piasters: ord.paid_piasters,
                      items: ord.items,
                      payments: ord.payments,
                      is_reprint: true,
                    },
                  });
                }}
                icon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {selectedOrder.status === 'refunded'
                  ? tx('طباعة إشعار مرتجع', 'Print Return Slip')
                  : t('posReprintCustomer')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const ord = selectedOrder;
                  void callKernelAction({
                    action: 'pos.print.reprint',
                    payload: {
                      order_id: ord.id,
                      job_type: 'kitchen_ticket',
                      reason: 'إعادة طباعة تذكرة مطبخ من سجل الفواتير',
                    },
                    actorId: props.user.id,
                    deviceId: activeDeviceId,
                  }).catch(() => undefined);
                  setPrintJob({
                    templateId: 'thermal_80_kitchen',
                    order: {
                      order_number: ord.order_number,
                      order_type: ord.order_type,
                      status: ord.status,
                      created_at: ord.created_at,
                      cashier_name: ord.cashier_name,
                      subtotal_piasters: ord.subtotal_piasters,
                      discount_piasters: ord.discount_piasters,
                      tax_piasters: ord.tax_piasters,
                      total_piasters: ord.total_piasters,
                      items: ord.items,
                      is_reprint: true,
                    },
                  });
                }}
                icon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {t('posReprintKitchen')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const ord = selectedOrder;
                  void callKernelAction({
                    action: 'pos.print.reprint',
                    payload: {
                      order_id: ord.id,
                      job_type: 'customer_receipt',
                      reason: 'إعادة طباعة A4 من سجل الفواتير',
                    },
                    actorId: props.user.id,
                    deviceId: activeDeviceId,
                  }).catch(() => undefined);
                  setPrintJob({
                    templateId: 'a4_invoice',
                    order: {
                      order_number: ord.order_number,
                      order_type: ord.order_type,
                      status: ord.status,
                      created_at: ord.created_at,
                      cashier_name: ord.cashier_name,
                      customer_name: ord.customer_name,
                      customer_phone: ord.customer_phone,
                      subtotal_piasters: ord.subtotal_piasters,
                      discount_piasters: ord.discount_piasters,
                      service_charge_piasters: ord.service_charge_piasters,
                      tax_piasters: ord.tax_piasters,
                      total_piasters: ord.total_piasters,
                      paid_piasters: ord.paid_piasters,
                      items: ord.items,
                      payments: ord.payments,
                      is_reprint: true,
                    },
                  });
                }}
                icon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {t('posReprintA4')}
              </Button>
            </div>

            {/* Void Open Order Section */}
            {selectedOrder.status === 'open' || selectedOrder.status === 'on_hold' ? (
              <div className="space-y-3 rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-4">
                <div className="flex items-center gap-2 font-bold text-[var(--tone-warning-ink)]">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('إلغاء الطلب المفتوح', 'Cancel Open Order')}</span>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[200px] flex-1">
                    <label className="mb-1 block font-semibold text-[var(--ink-primary)]">
                      {tx('سبب الإلغاء', 'Cancellation Reason')}
                    </label>
                    <input
                      type="text"
                      value={voidReason}
                      onChange={(e) => setVoidReason(e.target.value)}
                      placeholder={tx('مثال: تراجع العميل عن الطلب', 'e.g. Customer changed mind')}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    loading={voidBusy}
                    onClick={() => {
                      const reason = voidReason.trim();
                      if (!reason) {
                        props.notify('error', tx('اكتب سبب إلغاء الطلب أولاً.', 'Enter cancellation reason first.'));
                        return;
                      }
                      setVoidBusy(true);
                      void callKernelAction({
                        action: 'pos.order.voidOrder',
                        payload: {
                          order_id: selectedOrder.id,
                          reason,
                          approved_by_user_id: props.user.id,
                        },
                        actorId: props.user.id,
                        deviceId: activeDeviceId,
                      })
                        .then(async () => {
                          setVoidReason('');
                          closeOrderDrawer();
                          props.notify('success', tx('تم إلغاء الطلب وتحرير الطاولة بنجاح.', 'Open order cancelled cleanly.'));
                          await Promise.all([loadOrders(), props.onRefresh()]);
                        })
                        .catch((err: unknown) => {
                          props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
                        })
                        .finally(() => setVoidBusy(false));
                    }}
                  >
                    {tx('إلغاء الطلب', 'Cancel Order')}
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Refund Section for completed orders */}
            {selectedOrder.status === 'completed' ? (
              <div className="space-y-3 rounded-[var(--radius-card)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-4">
                <div className="flex items-center gap-2 font-bold text-[var(--tone-danger-ink)]">
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('عمل مرتجع للفاتورة', 'Process Order Return')}</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-primary)]">
                      {tx('مبلغ المرتجع (ج.م)', 'Refund Amount (EGP)')}
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      value={refundAmountEgp}
                      onChange={(e) => setRefundAmountEgp(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-primary)]">
                      {tx('سبب المرتجع', 'Reason')}
                    </label>
                    <input
                      type="text"
                      value={refundReason}
                      onChange={(e) => setRefundReason(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 font-semibold text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={refundRestock}
                    onChange={(e) => setRefundRestock(e.target.checked)}
                    className="rounded border-[var(--outline-strong)]"
                  />
                  <span>{tx('إرجاع الكمية للمخزون الصالح للبيع', 'Restock returned quantity')}</span>
                </label>
                <div className="flex items-center justify-end pt-1">
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => setPinModalOpen(true)}
                    icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('اعتماد المرتجع', 'Approve Return')}
                  </Button>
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

      <PrintPortal
        job={printJob}
        printConfig={props.bootstrap.print_config}
        onComplete={() => setPrintJob(null)}
      />
    </div>
  );
}
