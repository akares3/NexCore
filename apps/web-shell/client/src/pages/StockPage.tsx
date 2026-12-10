import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Barcode,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  Plus,
  Trash2,
  Truck,
} from 'lucide-react';
import { LedgerPreviewModal } from '../components/LedgerPreviewModal';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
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
  Modal,
  PageHeader,
  StatCard,
  type DataTableColumn,
} from '../components/UiPrimitives';
import {
  callKernelAction,
  checkDuplicateStockGuardApi,
  fetchDocumentContext,
  mapDocumentTimelineToEntries,
  previewLedgerActionApi,
  type LedgerPreviewResultDto,
} from '../lib/api';
import {
  TRANSFER_STATUS_AR,
  formatCostMilli,
  formatDateTime,
  formatEgp,
  formatNumber,
  translateErrorAr,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AuthUser,
  BootstrapData,
  DocumentContextResponse,
  NavRoute,
  StockMatrixItem,
  StockTransferRecord,
  WarehouseCostEntryDto,
} from '../lib/types';

export function StockPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  selectedRecordId?: string;
  onSelectRecord?: (id: string | undefined, label?: string) => void;
  onRefresh: () => Promise<void>;
  onNavigate: (target: NavRoute | `/${string}`) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { t, tx } = useI18n();
  const [search, setSearch] = useState<string>('');
  const [stockFilter, setStockFilter] = useState<string>('all');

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

  // Confirm Receive / Inspect Transfer Drawer
  const [receiveTransfer, setReceiveTransfer] = useState<StockTransferRecord | null>(null);
  const [receivedMap, setReceivedMap] = useState<Record<string, number>>({});
  const [receiveNotes, setReceiveNotes] = useState<string>('تم الاستلام بالمخزن');
  const [receiveBusy, setReceiveBusy] = useState<boolean>(false);
  const [transferContext, setTransferContext] = useState<DocumentContextResponse | null>(null);
  const [transferContextLoading, setTransferContextLoading] = useState<boolean>(false);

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

  // Phase 10: Barcode Scan Mode, Duplicate Transfer Guard, Ledger Preview
  const [scanInput, setScanInput] = useState<string>('');
  const [lastScannedLabel, setLastScannedLabel] = useState<string | null>(null);
  const [dupTransferWarnings, setDupTransferWarnings] = useState<string[]>([]);
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);
  const [previewResult, setPreviewResult] = useState<LedgerPreviewResultDto | null>(null);
  const [previewBusy, setPreviewBusy] = useState<boolean>(false);

  // Phase 13: Transfer Lifecycle (Submit / Cancel / Amend) + Per-Warehouse Moving-Average Costs
  const [transferLifecycleBusyId, setTransferLifecycleBusyId] = useState<string | null>(null);
  const [cancelTransferTarget, setCancelTransferTarget] = useState<StockTransferRecord | null>(null);
  const [cancelTransferReason, setCancelTransferReason] = useState<string>('');
  const [cancelTransferBusy, setCancelTransferBusy] = useState<boolean>(false);
  const [warehouseCosts, setWarehouseCosts] = useState<WarehouseCostEntryDto[]>([]);
  const [costWarehouseFilter, setCostWarehouseFilter] = useState<string>('all');

  const playScanBeep = (ok: boolean): void => {
    try {
      const AudioCtx = window.AudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = ok ? 'sine' : 'sawtooth';
      osc.frequency.value = ok ? 920 : 280;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (ok ? 0.09 : 0.18));
    } catch {
      // Headless or audio-restricted browser environments
    }
  };

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const matrix = props.bootstrap.stock_matrix;
  const items = useMemo(() => {
    return matrix.items.filter((i) => {
      if (stockFilter === 'low' && !i.is_low_stock) return false;
      if (stockFilter === 'transit' && i.total_in_transit_base_units <= 0) return false;
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        i.name.toLowerCase().includes(q) ||
        i.sku.toLowerCase().includes(q) ||
        (i.barcode ?? '').toLowerCase().includes(q)
      );
    });
  }, [matrix.items, stockFilter, search]);

  const whNameMap = new Map(
    props.bootstrap.warehouses.map((w) => [w.id, `${w.name} (${w.branch_name})`]),
  );
  const itemNameMap = new Map(matrix.items.map((i) => [i.item_id, i.name]));

  const openTransferDrawer = (trf: StockTransferRecord, syncRoute = true): void => {
    const initial: Record<string, number> = {};
    for (const line of trf.items) {
      initial[line.item_id] = line.dispatched_quantity_base_units;
    }
    setReceivedMap(initial);
    setReceiveNotes('تم الاستلام والفحص بالمخزن المستلم');
    setReceiveTransfer(trf);
    if (syncRoute) {
      props.onSelectRecord?.(trf.transfer_id, `تحويل #${trf.transfer_id.slice(-6)}`);
    }
  };

  useEffect(() => {
    if (!dispatchOpen || !fromWhId || !toWhId || fromWhId === toWhId) {
      setDupTransferWarnings([]);
      return;
    }
    let cancelled = false;
    const itemIds = dispatchLines.map((l) => l.itemId).filter(Boolean);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const check = await checkDuplicateStockGuardApi({
            check_type: 'transfer',
            from_warehouse_id: fromWhId,
            to_warehouse_id: toWhId,
            item_ids: itemIds,
          });
          if (!cancelled) {
            setDupTransferWarnings(check.has_duplicate ? check.warnings : []);
          }
        } catch {
          if (!cancelled) setDupTransferWarnings([]);
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dispatchOpen, fromWhId, toWhId, dispatchLines]);

  const handlePreviewLedger = async (
    targetAction: string,
    payload: Record<string, unknown>,
  ): Promise<void> => {
    setPreviewBusy(true);
    try {
      const preview = await previewLedgerActionApi({
        targetAction,
        payload,
        branchId: activeBranchId,
      });
      setPreviewResult(preview);
      setPreviewOpen(true);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleScanReconcileBarcode = (rawCode: string): void => {
    const code = rawCode.trim().toLowerCase();
    if (!code) return;
    const matched = matrix.items.find(
      (it) => (it.barcode ?? '').toLowerCase() === code || it.sku.toLowerCase() === code,
    );
    if (!matched) {
      playScanBeep(false);
      props.notify('error', tx(`كود غير مسجل: ${rawCode}`, `Unregistered code: ${rawCode}`));
      return;
    }
    setCountedQuantities((prev) => {
      const sysQty =
        matched.by_warehouse.find((c) => c.warehouse_id === reconcileWhId)?.on_hand_base_units ??
        0;
      const current = prev[matched.item_id] ?? sysQty;
      return { ...prev, [matched.item_id]: current + 1 };
    });
    setLastScannedLabel(matched.name);
    setScanInput('');
    playScanBeep(true);
  };

  useEffect(() => {
    if (!props.selectedRecordId) {
      setReceiveTransfer(null);
      return;
    }
    const matched = props.bootstrap.transfers.find((t) => t.transfer_id === props.selectedRecordId);
    if (matched) {
      openTransferDrawer(matched, false);
    }
  }, [props.selectedRecordId, props.bootstrap.transfers]);

  useEffect(() => {
    if (!receiveTransfer) {
      setTransferContext(null);
      return;
    }
    let cancelled = false;
    setTransferContextLoading(true);
    void (async () => {
      try {
        const ctx = await fetchDocumentContext('transfer', receiveTransfer.transfer_id);
        if (!cancelled) setTransferContext(ctx);
      } catch {
        if (!cancelled) setTransferContext(null);
      } finally {
        if (!cancelled) setTransferContextLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [receiveTransfer?.transfer_id]);

  const loadWarehouseCosts = async (): Promise<void> => {
    try {
      const res = await callKernelAction<{ count: number; costs: WarehouseCostEntryDto[] }>({
        action: 'inventory.warehouseCost.list',
        payload: { branch_id: activeBranchId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setWarehouseCosts(res.costs ?? []);
    } catch {
      setWarehouseCosts([]);
    }
  };

  useEffect(() => {
    void loadWarehouseCosts();
  }, [activeBranchId, props.bootstrap.transfers.length]);

  const canDisplayWarehouseCosts = useMemo(
    () => warehouseCosts.some((c) => c.avg_cost_milli_piasters !== null),
    [warehouseCosts],
  );

  const visibleWarehouseCosts = useMemo(() => {
    if (!canDisplayWarehouseCosts) return [];
    return warehouseCosts.filter(
      (c) => costWarehouseFilter === 'all' || c.warehouse_id === costWarehouseFilter,
    );
  }, [warehouseCosts, canDisplayWarehouseCosts, costWarehouseFilter]);

  const handleOpenDispatch = (): void => {
    const whs = props.bootstrap.warehouses;
    setFromWhId(whs[0]?.id ?? '');
    setToWhId(whs[1]?.id ?? whs[0]?.id ?? '');
    setDispatchLines([{ itemId: matrix.items[0]?.item_id ?? '', qty: 5 }]);
    setDispatchOpen(true);
  };

  const dispatchTransferAction = async (saveAsDraft: boolean): Promise<void> => {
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
          save_as_draft: saveAsDraft,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setDispatchOpen(false);
      props.notify(
        'success',
        saveAsDraft
          ? tx('تم حفظ التحويل كمسودة قبل الشحن.', 'Stock transfer saved as draft.')
          : tx(
              'تم إرسال التحويل المخزني بنجاح وأصبح "بالطريق" لحين تأكيد الاستلام.',
              'Stock transfer dispatched and now in transit.',
            ),
      );
      await Promise.all([props.onRefresh(), loadWarehouseCosts()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setDispatchBusy(false);
    }
  };

  const handleDispatchSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    await dispatchTransferAction(false);
  };

  const handleSubmitDraftTransfer = async (transferId: string): Promise<void> => {
    setTransferLifecycleBusyId(transferId);
    try {
      await callKernelAction({
        action: 'inventory.transfer.submit',
        payload: { transfer_id: transferId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم اعتماد التحويل وإرساله بالطريق.', 'Transfer submitted and dispatched.'));
      await Promise.all([props.onRefresh(), loadWarehouseCosts()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setTransferLifecycleBusyId(null);
    }
  };

  const handleConfirmCancelTransfer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!cancelTransferTarget || !cancelTransferReason.trim()) return;
    setCancelTransferBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.transfer.cancel',
        payload: {
          transfer_id: cancelTransferTarget.transfer_id,
          cancel_reason: cancelTransferReason.trim(),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setCancelTransferTarget(null);
      setCancelTransferReason('');
      setReceiveTransfer(null);
      props.onSelectRecord?.(undefined);
      props.notify('success', tx('تم إلغاء التحويل وعكس البضاعة للمخزن المرسل.', 'Transfer cancelled and stock restored.'));
      await Promise.all([props.onRefresh(), loadWarehouseCosts()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCancelTransferBusy(false);
    }
  };

  const handleAmendTransfer = async (transferId: string): Promise<void> => {
    setTransferLifecycleBusyId(transferId);
    try {
      await callKernelAction({
        action: 'inventory.transfer.amend',
        payload: { transfer_id: transferId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم إنشاء مسودة معدلة للتحويل.', 'Amended transfer draft created.'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setTransferLifecycleBusyId(null);
    }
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
            received_quantity_base_units:
              receivedMap[l.item_id] ?? l.dispatched_quantity_base_units,
          })),
          notes: receiveNotes.trim() || undefined,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setReceiveTransfer(null);
      props.onSelectRecord?.(undefined);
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
    setScanInput('');
    setLastScannedLabel(null);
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

  const stockColumns: DataTableColumn<StockMatrixItem>[] = [
    {
      key: 'name',
      header: 'الصنف',
      sortable: true,
      sortValue: (i) => i.name,
      render: (item) => <span className="font-bold text-[var(--ink-primary)]">{item.name}</span>,
    },
    {
      key: 'sku',
      header: 'SKU',
      numeric: true,
      sortable: true,
      sortValue: (i) => i.sku,
      render: (item) => <span className="text-[var(--ink-secondary)]">{item.sku}</span>,
    },
    ...matrix.warehouses.map<DataTableColumn<StockMatrixItem>>((wh) => ({
      key: `wh:${wh.warehouse_id}`,
      header: `${wh.warehouse_name} (${wh.branch_name})`,
      numeric: true,
      render: (item) => {
        const cell = item.by_warehouse.find((c) => c.warehouse_id === wh.warehouse_id);
        const qty = cell?.on_hand_base_units ?? 0;
        const transit = cell?.in_transit_in_base_units ?? 0;
        return (
          <div className="flex items-center gap-1.5">
            <span
              className={`font-bold ${
                cell?.is_low_stock
                  ? 'text-[var(--tone-warning-ink)]'
                  : qty <= 0
                    ? 'text-[var(--tone-danger-ink)]'
                    : 'text-[var(--ink-primary)]'
              }`}
            >
              {qty}
            </span>
            {transit > 0 ? <Badge tone="info">+{transit} بالطريق</Badge> : null}
          </div>
        );
      },
    })),
    {
      key: 'total',
      header: 'الإجمالي',
      numeric: true,
      sortable: true,
      sortValue: (i) => i.total_on_hand_base_units,
      render: (item) => (
        <span className="font-extrabold text-[var(--ink-primary)]">
          {item.total_on_hand_base_units}
        </span>
      ),
    },
  ];

  const transferColumns: DataTableColumn<StockTransferRecord>[] = [
    {
      key: 'dispatched_at',
      header: 'التاريخ',
      sortable: true,
      sortValue: (t) => t.dispatched_at,
      render: (trf) => (
        <span className="text-[var(--ink-secondary)]">{formatDateTime(trf.dispatched_at)}</span>
      ),
    },
    {
      key: 'from_warehouse_id',
      header: 'من مخزن',
      render: (trf) => (
        <span className="font-semibold text-[var(--ink-primary)]">
          {whNameMap.get(trf.from_warehouse_id) ?? trf.from_warehouse_id}
        </span>
      ),
    },
    {
      key: 'to_warehouse_id',
      header: 'إلى مخزن',
      render: (trf) => (
        <span className="font-semibold text-[var(--ink-primary)]">
          {whNameMap.get(trf.to_warehouse_id) ?? trf.to_warehouse_id}
        </span>
      ),
    },
    {
      key: 'items',
      header: 'الأصناف',
      render: (trf) => (
        <span className="text-[var(--ink-secondary)]">
          {trf.items
            .map(
              (l) =>
                `${itemNameMap.get(l.item_id) ?? l.item_id} (${l.dispatched_quantity_base_units})`,
            )
            .join('، ')}
        </span>
      ),
    },
    {
      key: 'status',
      header: tx('الحالة', 'Status'),
      render: (trf) => (
        <Badge
          tone={
            trf.status === 'received'
              ? 'success'
              : trf.status === 'received_with_variance' || trf.status === 'cancelled'
                ? 'danger'
                : trf.status === 'draft'
                  ? 'info'
                  : 'warning'
          }
        >
          {trf.status === 'draft'
            ? tx('مسودة', 'Draft')
            : trf.status === 'cancelled'
              ? tx('ملغى', 'Cancelled')
              : (TRANSFER_STATUS_AR[trf.status] ?? trf.status)}
        </Badge>
      ),
    },
    {
      key: 'action',
      header: tx('إجراء', 'Action'),
      render: (trf) => {
        const busy = transferLifecycleBusyId === trf.transfer_id;
        return (
          <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            {trf.status === 'draft' ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={busy}
                loading={busy}
                onClick={() => void handleSubmitDraftTransfer(trf.transfer_id)}
              >
                {tx('اعتماد', 'Submit')}
              </Button>
            ) : null}
            {trf.status === 'in_transit' ? (
              <>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => openTransferDrawer(trf)}
                  icon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  {tx('تأكيد الاستلام', 'Receive')}
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setCancelTransferReason('');
                    setCancelTransferTarget(trf);
                  }}
                >
                  {tx('إلغاء', 'Cancel')}
                </Button>
              </>
            ) : null}
            {trf.status === 'cancelled' ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                loading={busy}
                onClick={() => void handleAmendTransfer(trf.transfer_id)}
              >
                {tx('تعديل', 'Amend')}
              </Button>
            ) : null}
            {trf.status === 'received' || trf.status === 'received_with_variance' ? (
              <span className="text-[var(--ink-muted)]">{tx('عرض التفاصيل', 'View')}</span>
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('stockTitle')}
        subtitle={tx('أرصدة المخازن والتحويلات والجرد الدوري', 'Warehouse stock, transfers, and stocktakes')}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={matrix.items.length === 0}
              onClick={() => openReconcileDrawer()}
              icon={<ClipboardCheck className="h-4 w-4" aria-hidden="true" />}
            >
              {tx('جرد وتسوية', 'Stocktake')}
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={matrix.items.length === 0}
              onClick={() => {
                setWasteWhId(props.bootstrap.warehouses[0]?.id ?? '');
                setWasteItemId(matrix.items[0]?.item_id ?? '');
                setWasteOpen(true);
              }}
              icon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
            >
              تسجيل تالف / هالك
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={matrix.items.length === 0 || props.bootstrap.warehouses.length < 2}
              onClick={handleOpenDispatch}
              icon={<ArrowLeftRight className="h-4 w-4" aria-hidden="true" />}
            >
              تحويل بين المخازن
            </Button>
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

      <FilterBar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="بحث في مصفوفة الفروع بالاسم أو SKU أو الباركود..."
        activeChip={stockFilter}
        onChipChange={setStockFilter}
        hasActiveFilters={stockFilter !== 'all'}
        onReset={() => {
          setSearch('');
          setStockFilter('all');
        }}
        chips={[
          { id: 'all', label: 'كل الأصناف', count: matrix.items.length },
          { id: 'low', label: 'النواقص فقط', count: matrix.low_stock_item_count, tone: 'warning' },
          {
            id: 'transit',
            label: 'بالطريق',
            count: matrix.items.filter((i) => i.total_in_transit_base_units > 0).length,
            tone: 'info',
          },
        ]}
      />

      <DataTable
        columns={stockColumns}
        rows={items}
        getRowKey={(i) => i.item_id}
        caption="مصفوفة المخزون بالفروع"
        emptyState={
          <EmptyState
            icon={<Boxes className="h-6 w-6" />}
            title="لا توجد أصناف بالمخازن"
            description="أضف منتجات أو سجّل فاتورة شراء لتظهر أرصدة كل الفروع هنا."
            action={
              <Button type="button" variant="primary" onClick={() => props.onNavigate('catalog')}>
                إضافة منتجات
              </Button>
            }
          />
        }
      />

      {/* Transfers Tracking Table */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-[var(--ink-primary)]">
          {tx('حركة التحويلات المخزنية بين الفروع والمخازن', 'Warehouse Stock Transfers')}
        </h3>
        <DataTable
          columns={transferColumns}
          rows={props.bootstrap.transfers}
          getRowKey={(t) => t.transfer_id}
          onRowClick={(trf) => openTransferDrawer(trf)}
          caption={tx('حركة التحويلات المخزنية', 'Stock Transfers')}
          emptyTitle={tx('لا توجد تحويلات مخزنية مسجلة حتى الآن', 'No stock transfers yet')}
          emptyDescription={tx(
            'استخدم زر تحويل بين المخازن لتغذية فرع من المخزن المركزي.',
            'Use Transfer Stock to move inventory between warehouses.',
          )}
        />
      </div>

      {/* Phase 13: Per-Warehouse Moving Average Cost Valuation (Authorized Roles Only) */}
      {canDisplayWarehouseCosts ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--outline-subtle)] px-5 py-3.5">
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                {tx('تكلفة المخازن (المتوسط المرجح)', 'Per-Warehouse Moving-Average Costs')}
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                {tx(
                  'تقييم مستقل لمتوسط تكلفة كل صنف داخل كل مخزن',
                  'Independent moving-average valuation per warehouse and item',
                )}
              </p>
            </div>
            <select
              aria-label={tx('فلتر المخزن للتكلفة', 'Cost Warehouse Filter')}
              value={costWarehouseFilter}
              onChange={(e) => setCostWarehouseFilter(e.target.value)}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              <option value="all">{tx('كل المخازن', 'All Warehouses')}</option>
              {props.bootstrap.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.branch_name})
                </option>
              ))}
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">{tx('المخزن', 'Warehouse')}</th>
                  <th className="px-4 py-2.5 font-semibold">{tx('الصنف', 'Item')}</th>
                  <th className="px-4 py-2.5 font-semibold">{tx('الكمية', 'Qty')}</th>
                  <th className="px-4 py-2.5 font-semibold">{tx('متوسط الوحدة', 'Avg Cost')}</th>
                  <th className="px-4 py-2.5 font-semibold">{tx('إجمالي القيمة', 'Valuation')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--outline-subtle)] tabular-nums">
                {visibleWarehouseCosts.map((row) => (
                  <tr key={`${row.warehouse_id}:${row.item_id}`} className="hover:bg-[var(--surface-hover)]">
                    <td className="px-4 py-2.5 font-semibold text-[var(--ink-secondary)]">
                      {row.warehouse_name}
                    </td>
                    <td className="px-4 py-2.5 font-bold text-[var(--ink-primary)]">
                      {row.item_name}{' '}
                      <span className="font-mono text-[11px] text-[var(--ink-muted)]">({row.sku})</span>
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-[var(--ink-primary)]">
                      {formatNumber(row.qty_base_units)}
                    </td>
                    <td className="px-4 py-2.5 font-bold text-[var(--tone-info-ink)]">
                      {formatCostMilli(row.avg_cost_milli_piasters)}
                    </td>
                    <td className="px-4 py-2.5 font-extrabold text-[var(--ink-primary)]">
                      {formatEgp(row.total_valuation_piasters)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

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
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">من مخزن</label>
              <select
                value={fromWhId}
                onChange={(e) => setFromWhId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                {props.bootstrap.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.branch_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">إلى مخزن</label>
              <select
                value={toWhId}
                onChange={(e) => setToWhId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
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
              <span className="font-bold text-[var(--ink-primary)]">الأصناف المحوّلة</span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setDispatchLines((prev) => [
                    ...prev,
                    { itemId: matrix.items[0]?.item_id ?? '', qty: 1 },
                  ])
                }
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                إضافة صنف
              </Button>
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
                  className="min-h-[var(--control-height)] flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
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
                  className="min-h-[var(--control-height)] w-24 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums"
                />
                {dispatchLines.length > 1 ? (
                  <button
                    type="button"
                    aria-label="حذف"
                    onClick={() => setDispatchLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-[var(--radius-control)] p-2 text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              ملاحظات الشحنة
            </label>
            <input
              type="text"
              value={dispatchNotes}
              onChange={(e) => setDispatchNotes(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>

          {dupTransferWarnings.length > 0 ? (
            <div className="flex items-start gap-2 rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs font-semibold text-[var(--tone-warning-ink)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <div>
                  {tx(
                    'تنبيه: يوجد تحويل مخزني نشط بالفعل بالطريق لنفس المسار والأصناف!',
                    'Warning: an active in-transit transfer already exists on this route.',
                  )}
                </div>
                <div className="mt-0.5 text-[11px] opacity-80">{dupTransferWarnings.join(' • ')}</div>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setDispatchOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={previewBusy || fromWhId === toWhId || dispatchLines.every((l) => !l.itemId)}
              onClick={() =>
                void handlePreviewLedger('inventory.transfer.dispatch', {
                  from_warehouse_id: fromWhId,
                  to_warehouse_id: toWhId,
                  items: dispatchLines
                    .filter((l) => l.itemId && l.qty > 0)
                    .map((l) => ({ item_id: l.itemId, quantity_base_units: l.qty })),
                  notes: dispatchNotes.trim() || undefined,
                })
              }
              icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              {tx('معاينة القيد', 'Preview Ledger')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={dispatchBusy || fromWhId === toWhId || dispatchLines.every((l) => !l.itemId)}
              onClick={() => void dispatchTransferAction(true)}
            >
              {tx('حفظ كمسودة', 'Save Draft')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={dispatchBusy || fromWhId === toWhId}
              loading={dispatchBusy}
            >
              {dispatchBusy ? tx('جاري الإرسال...', 'Sending...') : tx('إرسال التحويل', 'Dispatch Transfer')}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Inspect / Confirm Receive Transfer Drawer */}
      <Drawer
        open={receiveTransfer !== null}
        title={
          receiveTransfer?.status === 'in_transit'
            ? 'تأكيد استلام التحويل المخزني (الخطوة 2 من 2)'
            : `تفاصيل التحويل المخزني #${receiveTransfer?.transfer_id.slice(-6) ?? ''}`
        }
        subtitle="تفاصيل الشحنة، السجلات المرتبطة، وسجل النشاط"
        onClose={() => {
          setReceiveTransfer(null);
          props.onSelectRecord?.(undefined);
        }}
        wide
      >
        {receiveTransfer ? (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-3">
              <Badge
                tone={
                  receiveTransfer.status === 'received'
                    ? 'success'
                    : receiveTransfer.status === 'received_with_variance' ||
                        receiveTransfer.status === 'cancelled'
                      ? 'danger'
                      : receiveTransfer.status === 'draft'
                        ? 'info'
                        : 'warning'
                }
              >
                {receiveTransfer.status === 'draft'
                  ? tx('مسودة', 'Draft')
                  : receiveTransfer.status === 'cancelled'
                    ? tx('ملغى', 'Cancelled')
                    : (TRANSFER_STATUS_AR[receiveTransfer.status] ?? receiveTransfer.status)}
              </Badge>
              <div className="flex flex-wrap gap-1.5">
                {receiveTransfer.status === 'draft' ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={transferLifecycleBusyId === receiveTransfer.transfer_id}
                    loading={transferLifecycleBusyId === receiveTransfer.transfer_id}
                    onClick={() => void handleSubmitDraftTransfer(receiveTransfer.transfer_id)}
                  >
                    {tx('اعتماد', 'Submit')}
                  </Button>
                ) : null}
                {receiveTransfer.status === 'in_transit' ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setCancelTransferReason('');
                      setCancelTransferTarget(receiveTransfer);
                    }}
                  >
                    {tx('إلغاء', 'Cancel')}
                  </Button>
                ) : null}
                {receiveTransfer.status === 'cancelled' ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={transferLifecycleBusyId === receiveTransfer.transfer_id}
                    loading={transferLifecycleBusyId === receiveTransfer.transfer_id}
                    onClick={() => void handleAmendTransfer(receiveTransfer.transfer_id)}
                  >
                    {tx('تعديل', 'Amend')}
                  </Button>
                ) : null}
              </div>
            </div>

            {transferContextLoading ? (
              <div className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-[var(--ink-muted)]">
                جارٍ تحميل السجلات المرتبطة...
              </div>
            ) : transferContext ? (
              <ConnectionsBar
                connections={transferContext.connections}
                onNavigate={(conn) => props.onNavigate(conn.route as `/${string}`)}
              />
            ) : null}

            <form
              onSubmit={(e) => {
                void handleConfirmReceive(e);
              }}
              className="space-y-4"
            >
              <div className="space-y-2.5">
                {receiveTransfer.items.map((line) => (
                  <div
                    key={line.item_id}
                    className="flex items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] p-3"
                  >
                    <div>
                      <div className="font-bold text-[var(--ink-primary)]">
                        {itemNameMap.get(line.item_id) ?? line.item_id}
                      </div>
                      <div className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
                        مرسَل: {line.dispatched_quantity_base_units}
                      </div>
                    </div>
                    {receiveTransfer.status === 'in_transit' ? (
                      <div className="flex items-center gap-2">
                        <span className="text-[var(--ink-secondary)]">المستلم فعلياً:</span>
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
                          className="min-h-[var(--control-height)] w-20 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 text-center font-bold text-[var(--ink-primary)] tabular-nums"
                        />
                      </div>
                    ) : (
                      <span className="font-bold text-[var(--ink-primary)] tabular-nums">
                        مستلم: {line.received_quantity_base_units}
                      </span>
                    )}
                  </div>
                ))}
              </div>

              {receiveTransfer.status === 'in_transit' ? (
                <>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      ملاحظات الاستلام
                    </label>
                    <input
                      type="text"
                      value={receiveNotes}
                      onChange={(e) => setReceiveNotes(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
                    />
                  </div>
                  <div className="flex flex-wrap justify-end gap-2 pt-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setReceiveTransfer(null);
                        props.onSelectRecord?.(undefined);
                      }}
                    >
                      {tx('إلغاء', 'Cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={previewBusy}
                      onClick={() =>
                        void handlePreviewLedger('inventory.transfer.confirmReceive', {
                          transfer_id: receiveTransfer.transfer_id,
                          received_items: receiveTransfer.items.map((l) => ({
                            item_id: l.item_id,
                            received_quantity_base_units:
                              receivedMap[l.item_id] ?? l.dispatched_quantity_base_units,
                          })),
                          notes: receiveNotes.trim() || undefined,
                        })
                      }
                      icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      {tx('معاينة القيد', 'Preview Ledger')}
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={receiveBusy}
                      loading={receiveBusy}
                    >
                      {receiveBusy ? tx('جاري الترحيل...', 'Confirming...') : tx('تأكيد الاستلام', 'Confirm Receive')}
                    </Button>
                  </div>
                </>
              ) : null}
            </form>

            {transferContext ? (
              <ActivityTimeline entries={mapDocumentTimelineToEntries(transferContext.timeline)} />
            ) : null}
          </div>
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
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">المخزن</label>
            <select
              value={wasteWhId}
              onChange={(e) => setWasteWhId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.branch_name})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">الصنف</label>
            <select
              value={wasteItemId}
              onChange={(e) => setWasteItemId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {matrix.items.map((it) => (
                <option key={it.item_id} value={it.item_id}>
                  {it.name} ({it.sku})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              الكمية التالفة
            </label>
            <input
              type="number"
              min="1"
              step="1"
              value={wasteQty}
              onChange={(e) => setWasteQty(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">سبب الإتلاف</label>
            <input
              type="text"
              value={wasteReason}
              onChange={(e) => setWasteReason(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setWasteOpen(false)}>
              إلغاء
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={wasteBusy}
              loading={wasteBusy}
            >
              {wasteBusy ? 'جاري التسجيل...' : 'تسجيل الهالك'}
            </Button>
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
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              اختر المخزن المجرود
            </label>
            <select
              value={reconcileWhId}
              onChange={(e) => openReconcileDrawer(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.branch_name})
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-bold text-[var(--ink-primary)]">
                <Barcode className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                {tx('وضع مسح الباركود', 'Barcode Scan Mode')}
              </span>
              {lastScannedLabel ? (
                <Badge tone="success">+1 {lastScannedLabel}</Badge>
              ) : null}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleScanReconcileBarcode(scanInput);
                  }
                }}
                placeholder={tx('امسح الباركود أو SKU...', 'Scan barcode or SKU...')}
                className="min-h-[var(--control-height)] flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 font-mono text-xs text-[var(--ink-primary)]"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleScanReconcileBarcode(scanInput)}
              >
                {tx('إضافة +1', 'Scan +1')}
              </Button>
            </div>
          </div>

          <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--outline-subtle)]">
            <table className="w-full text-right">
              <thead className="bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                <tr>
                  <th className="px-3 py-2 font-semibold">الصنف</th>
                  <th className="px-3 py-2 font-semibold">بالنظام</th>
                  <th className="px-3 py-2 font-semibold">العدّ الفعلي</th>
                  <th className="px-3 py-2 font-semibold">الفرق</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--outline-subtle)]">
                {matrix.items.map((it) => {
                  const sysQty =
                    it.by_warehouse.find((c) => c.warehouse_id === reconcileWhId)
                      ?.on_hand_base_units ?? 0;
                  const counted = countedQuantities[it.item_id] ?? sysQty;
                  const diff = counted - sysQty;
                  return (
                    <tr key={it.item_id}>
                      <td className="px-3 py-2 font-bold text-[var(--ink-primary)]">{it.name}</td>
                      <td className="px-3 py-2 text-[var(--ink-secondary)] tabular-nums">{sysQty}</td>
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
                          className="min-h-[32px] w-20 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-center font-bold text-[var(--ink-primary)] tabular-nums"
                        />
                      </td>
                      <td className="px-3 py-2 font-bold tabular-nums">
                        <span
                          className={
                            diff === 0
                              ? 'text-[var(--ink-muted)]'
                              : diff > 0
                                ? 'text-[var(--tone-success-ink)]'
                                : 'text-[var(--tone-danger-ink)]'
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

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setReconcileOpen(false)}
            >
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={previewBusy || matrix.items.length === 0}
              onClick={() =>
                void handlePreviewLedger('inventory.stock.reconcile', {
                  warehouse_id: reconcileWhId,
                  counted_lines: matrix.items.map((item) => ({
                    item_id: item.item_id,
                    counted_qty_base_units: countedQuantities[item.item_id] ?? 0,
                  })),
                  approved_by_user_id: props.user.id,
                  counted_by: props.user.id,
                })
              }
              icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              {tx('معاينة القيد', 'Preview Ledger')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setReconcilePinOpen(true)}
            >
              {tx('اعتماد الجرد', 'Approve Reconcile')}
            </Button>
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

      <LedgerPreviewModal
        open={previewOpen}
        preview={previewResult}
        onClose={() => setPreviewOpen(false)}
      />

      {/* Phase 13: Cancel In-Transit Transfer Reason Modal */}
      <Modal
        open={cancelTransferTarget !== null}
        title={tx('إلغاء التحويل المخزني', 'Cancel Stock Transfer')}
        onClose={() => setCancelTransferTarget(null)}
      >
        <form
          onSubmit={(e) => {
            void handleConfirmCancelTransfer(e);
          }}
          className="space-y-3 text-xs"
        >
          <p className="text-[var(--ink-secondary)]">
            {tx(
              'سيتم إعادة الكمية للمخزن المرسل وعكس قيد البضاعة بالطريق (1220).',
              'Dispatched stock will return to source warehouse and in-transit GL (1220) will be reversed.',
            )}
          </p>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('سبب الإلغاء', 'Cancel Reason')}
            </label>
            <input
              type="text"
              value={cancelTransferReason}
              onChange={(e) => setCancelTransferReason(e.target.value)}
              placeholder={tx('مثال: إلغاء الشحنة قبل خروجها', 'Reason for cancellation')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setCancelTransferTarget(null)}>
              {tx('رجوع', 'Back')}
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={cancelTransferBusy || !cancelTransferReason.trim()}
              loading={cancelTransferBusy}
            >
              {tx('إلغاء', 'Cancel')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
