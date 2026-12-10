import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Plus,
  Receipt,
  RefreshCw,
  Trash2,
  Truck,
  UserPlus,
  Wallet,
} from 'lucide-react';
import { LedgerPreviewModal } from '../components/LedgerPreviewModal';
import {
  ActivityTimeline,
  Badge,
  Button,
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
  apiGet,
  callKernelAction,
  checkDuplicateStockGuardApi,
  fetchDocumentContext,
  mapDocumentTimelineToEntries,
  previewLedgerActionApi,
  type LedgerPreviewResultDto,
} from '../lib/api';
import {
  ACCOUNT_ROLE_AR,
  PURCHASE_STATUS_AR,
  formatDateShort,
  formatEgp,
  formatNumber,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AuthUser,
  BootstrapData,
  DocumentContextResponse,
  NavRoute,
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
  selectedRecordId?: string;
  quickAction?: number;
  onSelectRecord?: (id: string | undefined, label?: string) => void;
  onNavigate?: (target: NavRoute | `/${string}`) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { t, tx } = useI18n();
  const [tab, setTab] = useState<'invoices' | 'suppliers'>('invoices');
  const [suppliers, setSuppliers] = useState<SupplierSummaryRecord[]>([]);
  const [invoices, setInvoices] = useState<PurchaseInvoiceRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // Inspect Purchase Invoice Drawer (/purchases/:id)
  const [selectedInvoice, setSelectedInvoice] = useState<PurchaseInvoiceRecord | null>(null);
  const [docContext, setDocContext] = useState<DocumentContextResponse | null>(null);
  const [contextLoading, setContextLoading] = useState<boolean>(false);
  const [contextError, setContextError] = useState<string | null>(null);

  // Add / Edit Supplier Drawer
  const [supDrawerOpen, setSupDrawerOpen] = useState<boolean>(false);
  const [editingSupplier, setEditingSupplier] = useState<SupplierSummaryRecord | null>(null);
  const [supName, setSupName] = useState<string>('');
  const [supPhone, setSupPhone] = useState<string>('');
  const [supTaxId, setSupTaxId] = useState<string>('');
  const [supTerms, setSupTerms] = useState<string>('آجل 30 يوم');
  const [supActive, setSupActive] = useState<boolean>(true);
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

  // Phase 10: Duplicate Invoice Guard & Ledger Preview
  const [dupPurchaseWarnings, setDupPurchaseWarnings] = useState<string[]>([]);
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);
  const [previewResult, setPreviewResult] = useState<LedgerPreviewResultDto | null>(null);
  const [previewBusy, setPreviewBusy] = useState<boolean>(false);

  // Phase 13: Purchase Document Lifecycle (Submit / Cancel / Amend)
  const [lifecycleBusyId, setLifecycleBusyId] = useState<string | null>(null);
  const [cancelTargetInvoice, setCancelTargetInvoice] = useState<PurchaseInvoiceRecord | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [cancelBusy, setCancelBusy] = useState<boolean>(false);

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

  useEffect(() => {
    if (!props.selectedRecordId) {
      setSelectedInvoice(null);
      return;
    }
    const matched = invoices.find((inv) => inv.id === props.selectedRecordId);
    if (matched) {
      setSelectedInvoice(matched);
    }
  }, [props.selectedRecordId, invoices]);

  useEffect(() => {
    if (!selectedInvoice) {
      setDocContext(null);
      setContextError(null);
      return;
    }
    let cancelled = false;
    setContextLoading(true);
    setContextError(null);
    void (async () => {
      try {
        const ctx = await fetchDocumentContext('purchase', selectedInvoice.id);
        if (!cancelled) setDocContext(ctx);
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
  }, [selectedInvoice?.id]);

  const openNewPurchaseDrawer = (): void => {
    const firstSup = suppliers[0]?.id ?? props.bootstrap.suppliers[0]?.id ?? '';
    const branchWh =
      props.bootstrap.warehouses.find((w) => w.branch_id === activeBranchId)?.id ??
      props.bootstrap.warehouses[0]?.id ??
      '';
    const firstItem = props.bootstrap.stock_matrix.items[0];
    setInvSupplierId(firstSup);
    setInvWarehouseId(branchWh);
    setInvNumber(
      `PUR-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(10 + Math.random() * 90)}`,
    );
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

  useEffect(() => {
    if (props.quickAction && suppliers.length > 0 && props.bootstrap.stock_matrix.items.length > 0) {
      openNewPurchaseDrawer();
    }
  }, [props.quickAction]);

  const handleCreateSupplier = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!supName.trim()) return;
    setSupBusy(true);
    try {
      if (editingSupplier) {
        await callKernelAction({
          action: 'inventory.supplier.update',
          payload: {
            supplier_id: editingSupplier.id,
            name: supName.trim(),
            phone: supPhone.trim() || null,
            tax_id: supTaxId.trim() || null,
            payment_terms: supTerms.trim() || null,
            is_active: supActive ? 1 : 0,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        props.notify('success', tx('تم تحديث بيانات المورد', 'Supplier updated'));
      } else {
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
        props.notify('success', tx('تم إضافة المورد بنجاح', 'Supplier created'));
      }
      setSupDrawerOpen(false);
      setEditingSupplier(null);
      setSupName('');
      setSupPhone('');
      setSupTaxId('');
      setSupActive(true);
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

  const recordPurchaseInvoice = async (saveAsDraft: boolean): Promise<void> => {
    if (!invSupplierId || !invWarehouseId || invLines.length === 0) return;
    setInvBusy(true);
    try {
      const apiLines = buildDraftApiLines();
      const targetBranchId =
        props.bootstrap.warehouses.find((w) => w.id === invWarehouseId)?.branch_id ?? activeBranchId;

      await callKernelAction({
        action: 'inventory.purchase.recordWithGl',
        payload: {
          branch_id: targetBranchId,
          warehouse_id: invWarehouseId,
          supplier_id: invSupplierId,
          invoice_number: invNumber.trim(),
          invoice_date: invDate,
          created_by: props.user.id,
          save_as_draft: saveAsDraft,
          lines: apiLines,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });

      setInvDrawerOpen(false);
      props.notify(
        'success',
        saveAsDraft
          ? tx('تم حفظ فاتورة الشراء كمسودة للمراجعة قبل الاعتماد.', 'Purchase invoice saved as draft.')
          : tx(
              'تم تسجيل فاتورة الشراء، إضافة الكميات للمخزن، وترحيل قيد ضريبة المدخلات 14% وذمم المورد.',
              'Purchase invoice posted to stock and general ledger.',
            ),
      );
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setInvBusy(false);
    }
  };

  const handleRecordPurchase = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    await recordPurchaseInvoice(false);
  };

  const handleSubmitDraftInvoice = async (invoiceId: string): Promise<void> => {
    setLifecycleBusyId(invoiceId);
    try {
      await callKernelAction({
        action: 'inventory.purchase.submit',
        payload: { purchase_invoice_id: invoiceId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم اعتماد الفاتورة وإدخال الكميات للمخزن.', 'Purchase invoice submitted.'));
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLifecycleBusyId(null);
    }
  };

  const handleConfirmCancelInvoice = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!cancelTargetInvoice || !cancelReason.trim()) return;
    setCancelBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.purchase.cancel',
        payload: {
          purchase_invoice_id: cancelTargetInvoice.id,
          cancel_reason: cancelReason.trim(),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setCancelTargetInvoice(null);
      setCancelReason('');
      props.notify('success', tx('تم إلغاء الفاتورة وعكس المخزون والقيد.', 'Purchase invoice cancelled with reversals.'));
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCancelBusy(false);
    }
  };

  const handleAmendInvoice = async (invoiceId: string): Promise<void> => {
    setLifecycleBusyId(invoiceId);
    try {
      await callKernelAction({
        action: 'inventory.purchase.amend',
        payload: { purchase_invoice_id: invoiceId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم إنشاء مسودة معدلة للفاتورة.', 'Amended draft purchase invoice created.'));
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLifecycleBusyId(null);
    }
  };

  const handleSettleInvoice = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!settleInvoice) return;
    setSettleBusy(true);
    try {
      const amtPiasters = parseEgpToPiasters(settleAmountEgp);
      if (amtPiasters <= 0) throw new Error('أدخل مبلغ سداد صحيح');
      await callKernelAction({
        action: 'inventory.purchase.settleWithGl',
        payload: {
          purchase_invoice_id: settleInvoice.id,
          amount_piasters: amtPiasters,
          paid_from_account_role: settleAccountRole,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setSettleInvoice(null);
      props.notify('success', tx('تم تسجيل سداد المورد وتحديث القيد المحاسبي بنجاح.', 'Supplier payment recorded.'));
      await Promise.all([loadPurchases(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSettleBusy(false);
    }
  };

  const isDraftInvoice = (inv: PurchaseInvoiceRecord): boolean =>
    inv.docstatus === 0 || inv.status === 'draft';
  const isCancelledInvoice = (inv: PurchaseInvoiceRecord): boolean =>
    inv.docstatus === 2 || inv.status === 'reversed';

  const totalPayables = invoices
    .filter((i) => !isDraftInvoice(i) && !isCancelledInvoice(i))
    .reduce((sum, i) => sum + Math.max(0, i.total_piasters - i.paid_amount_piasters), 0);
  const totalPurchases = invoices
    .filter((i) => !isDraftInvoice(i) && !isCancelledInvoice(i))
    .reduce((sum, i) => sum + i.total_piasters, 0);
  const totals = computeDraftTotals();

  useEffect(() => {
    if (!invDrawerOpen || !invSupplierId || (!invNumber.trim() && totals.total <= 0)) {
      setDupPurchaseWarnings([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const check = await checkDuplicateStockGuardApi({
            check_type: 'purchase',
            supplier_id: invSupplierId,
            invoice_number: invNumber.trim() || undefined,
            total_piasters: totals.total > 0 ? totals.total : undefined,
          });
          if (!cancelled) {
            setDupPurchaseWarnings(check.has_duplicate ? check.warnings : []);
          }
        } catch {
          if (!cancelled) setDupPurchaseWarnings([]);
        }
      })();
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [invDrawerOpen, invSupplierId, invNumber, totals.total]);

  const buildDraftApiLines = () =>
    invLines.map((line) => {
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

  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      if (statusFilter === 'draft' && !isDraftInvoice(inv)) return false;
      if (statusFilter === 'reversed' && !isCancelledInvoice(inv)) return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'draft' &&
        statusFilter !== 'reversed' &&
        (inv.status !== statusFilter || isDraftInvoice(inv) || isCancelledInvoice(inv))
      ) {
        return false;
      }
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        inv.invoice_number.toLowerCase().includes(q) ||
        inv.supplier_name.toLowerCase().includes(q) ||
        inv.warehouse_name.toLowerCase().includes(q)
      );
    });
  }, [invoices, statusFilter, search]);

  const filteredSuppliers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      (s) => s.name.toLowerCase().includes(q) || (s.phone ?? '').includes(q),
    );
  }, [suppliers, search]);

  const invoiceColumns: DataTableColumn<PurchaseInvoiceRecord>[] = [
    {
      key: 'invoice_number',
      header: 'رقم الفاتورة',
      sortable: true,
      sortValue: (i) => i.invoice_number,
      render: (inv) => (
        <span className="font-bold text-[var(--ink-primary)] tabular-nums">
          {inv.invoice_number}
        </span>
      ),
    },
    {
      key: 'invoice_date',
      header: 'التاريخ',
      sortable: true,
      sortValue: (i) => i.invoice_date,
      render: (inv) => (
        <span className="text-[var(--ink-secondary)]">{formatDateShort(inv.invoice_date)}</span>
      ),
    },
    {
      key: 'supplier_name',
      header: 'المورد',
      sortable: true,
      sortValue: (i) => i.supplier_name,
      render: (inv) => <span className="font-semibold text-[var(--ink-primary)]">{inv.supplier_name}</span>,
    },
    {
      key: 'warehouse_name',
      header: 'المخزن المستلم',
      render: (inv) => <span className="text-[var(--ink-secondary)]">{inv.warehouse_name}</span>,
    },
    {
      key: 'vat',
      header: 'صافي + ضريبة 14%',
      numeric: true,
      render: (inv) => (
        <span className="text-[var(--ink-secondary)]">
          {formatEgp(inv.subtotal_piasters)} +{' '}
          <span className="font-semibold text-[var(--tone-info-ink)]">
            {formatEgp(inv.vat_piasters)}
          </span>
        </span>
      ),
    },
    {
      key: 'total_piasters',
      header: 'الإجمالي',
      numeric: true,
      sortable: true,
      sortValue: (i) => i.total_piasters,
      render: (inv) => (
        <span className="font-bold text-[var(--ink-primary)]">{formatEgp(inv.total_piasters)}</span>
      ),
    },
    {
      key: 'remaining',
      header: 'المتبقي',
      numeric: true,
      render: (inv) => {
        const remaining = Math.max(0, inv.total_piasters - inv.paid_amount_piasters);
        return (
          <span className="font-bold text-[var(--tone-warning-ink)]">{formatEgp(remaining)}</span>
        );
      },
    },
    {
      key: 'status',
      header: tx('الحالة / إجراءات', 'Status / Actions'),
      render: (inv) => {
        const draft = isDraftInvoice(inv);
        const cancelled = isCancelledInvoice(inv);
        const remaining = Math.max(0, inv.total_piasters - inv.paid_amount_piasters);
        const busy = lifecycleBusyId === inv.id;
        return (
          <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            <Badge
              tone={
                draft
                  ? 'info'
                  : cancelled
                    ? 'danger'
                    : inv.status === 'paid'
                      ? 'success'
                      : 'warning'
              }
            >
              {draft
                ? tx('مسودة', 'Draft')
                : cancelled
                  ? tx('ملغاة', 'Cancelled')
                  : (PURCHASE_STATUS_AR[inv.status] ?? inv.status)}
            </Badge>
            {draft ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={busy}
                loading={busy}
                onClick={() => void handleSubmitDraftInvoice(inv.id)}
              >
                {tx('اعتماد', 'Submit')}
              </Button>
            ) : null}
            {!draft && !cancelled && remaining > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setSettleInvoice(inv);
                  setSettleAmountEgp((remaining / 100).toFixed(2));
                }}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-[var(--radius-control)] border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--tone-success-ink)] hover:opacity-90"
              >
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                <span>{tx('سداد', 'Pay')}</span>
              </button>
            ) : null}
            {!draft && !cancelled && inv.paid_amount_piasters === 0 ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setCancelReason('');
                  setCancelTargetInvoice(inv);
                }}
              >
                {tx('إلغاء', 'Cancel')}
              </Button>
            ) : null}
            {cancelled ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                loading={busy}
                onClick={() => void handleAmendInvoice(inv.id)}
              >
                {tx('تعديل', 'Amend')}
              </Button>
            ) : null}
          </div>
        );
      },
    },
  ];

  const supplierColumns: DataTableColumn<SupplierSummaryRecord>[] = [
    {
      key: 'name',
      header: 'اسم المورد',
      sortable: true,
      sortValue: (s) => s.name,
      render: (s) => <span className="font-bold text-[var(--ink-primary)]">{s.name}</span>,
    },
    {
      key: 'phone',
      header: 'الهاتف',
      numeric: true,
      render: (s) => <span className="text-[var(--ink-secondary)]">{s.phone ?? '—'}</span>,
    },
    {
      key: 'tax_id',
      header: 'الرقم الضريبي',
      numeric: true,
      render: (s) => <span className="text-[var(--ink-secondary)]">{s.tax_id ?? '—'}</span>,
    },
    {
      key: 'payment_terms',
      header: 'شروط الدفع',
      render: (s) => <span className="text-[var(--ink-secondary)]">{s.payment_terms ?? '—'}</span>,
    },
    {
      key: 'total_invoiced_piasters',
      header: 'إجمالي الفواتير',
      numeric: true,
      sortable: true,
      sortValue: (s) => s.total_invoiced_piasters ?? 0,
      render: (s) => (
        <span className="font-semibold text-[var(--ink-primary)]">
          {formatEgp(s.total_invoiced_piasters ?? 0)}
        </span>
      ),
    },
    {
      key: 'balance',
      header: 'الرصيد المتبقي له',
      numeric: true,
      render: (s) => {
        const balance = Math.max(0, (s.total_invoiced_piasters ?? 0) - (s.total_paid_piasters ?? 0));
        return (
          <span className="font-extrabold text-[var(--tone-warning-ink)]">
            {formatEgp(balance)}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: t('actions'),
      render: (s) => (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            setEditingSupplier(s);
            setSupName(s.name);
            setSupPhone(s.phone ?? '');
            setSupTaxId(s.tax_id ?? '');
            setSupTerms(s.payment_terms ?? '');
            setSupActive(s.is_active !== 0);
            setSupDrawerOpen(true);
          }}
        >
          {t('edit')}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('purchasesTitle')}
        subtitle={tx('فواتير التوريد والذمم وحساب ضريبة المدخلات', 'Supplier invoices, payables, and input VAT')}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadPurchases()}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              {t('refresh')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setSupDrawerOpen(true)}
              icon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
            >
              مورد جديد
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={suppliers.length === 0 || props.bootstrap.stock_matrix.items.length === 0}
              onClick={openNewPurchaseDrawer}
              icon={<Plus className="h-4 w-4" aria-hidden="true" />}
            >
              فاتورة شراء جديدة
            </Button>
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
      <div className="flex gap-2 border-b border-[var(--outline-subtle)] pb-3">
        <Button
          type="button"
          variant={tab === 'invoices' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setTab('invoices')}
        >
          فواتير الشراء ({invoices.length})
        </Button>
        <Button
          type="button"
          variant={tab === 'suppliers' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setTab('suppliers')}
        >
          دليل الموردين وأرصدتهم ({suppliers.length})
        </Button>
      </div>

      <FilterBar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder={
          tab === 'invoices'
            ? 'بحث برقم الفاتورة أو المورد أو المخزن...'
            : 'بحث باسم المورد أو الهاتف...'
        }
        activeChip={tab === 'invoices' ? statusFilter : undefined}
        onChipChange={tab === 'invoices' ? setStatusFilter : undefined}
        hasActiveFilters={statusFilter !== 'all'}
        onReset={() => {
          setSearch('');
          setStatusFilter('all');
        }}
        chips={
          tab === 'invoices'
            ? [
                { id: 'all', label: tx('الكل', 'All'), count: invoices.length },
                {
                  id: 'draft',
                  label: tx('مسودة', 'Draft'),
                  count: invoices.filter((i) => isDraftInvoice(i)).length,
                  tone: 'info',
                },
                {
                  id: 'posted',
                  label: tx('مستحقة', 'Unpaid'),
                  count: invoices.filter((i) => i.status === 'posted' && !isDraftInvoice(i)).length,
                  tone: 'warning',
                },
                {
                  id: 'paid',
                  label: tx('مدفوعة', 'Paid'),
                  count: invoices.filter((i) => i.status === 'paid').length,
                  tone: 'success',
                },
                {
                  id: 'reversed',
                  label: tx('ملغاة', 'Cancelled'),
                  count: invoices.filter((i) => isCancelledInvoice(i)).length,
                  tone: 'danger',
                },
              ]
            : undefined
        }
      />

      {tab === 'invoices' ? (
        <DataTable
          columns={invoiceColumns}
          rows={filteredInvoices}
          getRowKey={(i) => i.id}
          onRowClick={(inv) => {
            setSelectedInvoice(inv);
            props.onSelectRecord?.(inv.id, inv.invoice_number);
          }}
          caption="فواتير الشراء والموردين"
          emptyState={
            <EmptyState
              icon={<Receipt className="h-6 w-6" />}
              title="لا توجد فواتير شراء مسجلة بعد"
              description="أضف مورداً ومنتجاً ثم سجّل أول فاتورة شراء لإدخال البضاعة للمخزن وتحديث حسابات ضريبة القيمة المضافة."
              action={
                suppliers.length === 0 ? (
                  <Button type="button" variant="primary" onClick={() => setSupDrawerOpen(true)}>
                    إضافة أول مورد الآن
                  </Button>
                ) : (
                  <Button type="button" variant="primary" onClick={openNewPurchaseDrawer}>
                    تسجيل أول فاتورة شراء
                  </Button>
                )
              }
            />
          }
        />
      ) : (
        <DataTable
          columns={supplierColumns}
          rows={filteredSuppliers}
          getRowKey={(s) => s.id}
          caption="دليل الموردين"
          emptyTitle="لا يوجد موردون مسجلون"
          emptyDescription="أضف أول مورد للبدء في تسجيل فواتير الشراء."
        />
      )}

      {/* Inspect Purchase Invoice Drawer (/purchases/:id) */}
      <Drawer
        open={selectedInvoice !== null}
        title={`تفاصيل فاتورة الشراء ${selectedInvoice?.invoice_number ?? ''}`}
        subtitle={
          selectedInvoice
            ? `${selectedInvoice.supplier_name} · ${formatDateShort(selectedInvoice.invoice_date)}`
            : undefined
        }
        onClose={() => {
          setSelectedInvoice(null);
          props.onSelectRecord?.(undefined);
        }}
        wide
      >
        {selectedInvoice ? (
          <div className="space-y-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-3">
              <div className="flex items-center gap-2">
                <Badge
                  tone={
                    isDraftInvoice(selectedInvoice)
                      ? 'info'
                      : isCancelledInvoice(selectedInvoice)
                        ? 'danger'
                        : selectedInvoice.status === 'paid'
                          ? 'success'
                          : 'warning'
                  }
                >
                  {isDraftInvoice(selectedInvoice)
                    ? tx('مسودة', 'Draft')
                    : isCancelledInvoice(selectedInvoice)
                      ? tx('ملغاة', 'Cancelled')
                      : (PURCHASE_STATUS_AR[selectedInvoice.status] ?? selectedInvoice.status)}
                </Badge>
                {selectedInvoice.amended_from ? (
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    {tx('معدلة من مستند ملغى', 'Amended document')}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {isDraftInvoice(selectedInvoice) ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={lifecycleBusyId === selectedInvoice.id}
                    loading={lifecycleBusyId === selectedInvoice.id}
                    onClick={() => void handleSubmitDraftInvoice(selectedInvoice.id)}
                  >
                    {tx('اعتماد', 'Submit')}
                  </Button>
                ) : null}
                {!isDraftInvoice(selectedInvoice) &&
                !isCancelledInvoice(selectedInvoice) &&
                selectedInvoice.paid_amount_piasters === 0 ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setCancelReason('');
                      setCancelTargetInvoice(selectedInvoice);
                    }}
                  >
                    {tx('إلغاء', 'Cancel')}
                  </Button>
                ) : null}
                {isCancelledInvoice(selectedInvoice) ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={lifecycleBusyId === selectedInvoice.id}
                    loading={lifecycleBusyId === selectedInvoice.id}
                    onClick={() => void handleAmendInvoice(selectedInvoice.id)}
                  >
                    {tx('تعديل', 'Amend')}
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="grid gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3.5 sm:grid-cols-3 tabular-nums">
              <div>
                <span className="text-[var(--ink-muted)]">الإجمالي:</span>
                <div className="mt-0.5 font-extrabold text-[var(--ink-primary)]">
                  {formatEgp(selectedInvoice.total_piasters)}
                </div>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">المدفوع:</span>
                <div className="mt-0.5 font-bold text-[var(--tone-success-ink)]">
                  {formatEgp(selectedInvoice.paid_amount_piasters)}
                </div>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">المتبقي:</span>
                <div className="mt-0.5 font-bold text-[var(--tone-warning-ink)]">
                  {formatEgp(
                    Math.max(0, selectedInvoice.total_piasters - selectedInvoice.paid_amount_piasters),
                  )}
                </div>
              </div>
            </div>

            {contextLoading ? (
              <div className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-[var(--ink-muted)]">
                جارٍ تحميل السجلات المرتبطة...
              </div>
            ) : docContext ? (
              <ConnectionsBar
                connections={docContext.connections}
                onNavigate={(conn) => props.onNavigate?.(conn.route as `/${string}`)}
              />
            ) : contextError ? (
              <div className="rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-[var(--tone-warning-ink)]">
                {contextError}
              </div>
            ) : null}

            <div>
              <h4 className="mb-2 font-bold text-[var(--ink-primary)]">بنود الفاتورة</h4>
              <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--outline-subtle)]">
                <table className="w-full text-right">
                  <thead className="bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">الصنف</th>
                      <th className="px-3 py-2 font-semibold">الكمية</th>
                      <th className="px-3 py-2 font-semibold">الضريبة</th>
                      <th className="px-3 py-2 font-semibold">الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--outline-subtle)] tabular-nums">
                    {selectedInvoice.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-2 font-semibold text-[var(--ink-primary)]">
                          {l.item_name}
                        </td>
                        <td className="px-3 py-2">{l.purchase_qty}</td>
                        <td className="px-3 py-2">{formatEgp(l.line_vat_piasters)}</td>
                        <td className="px-3 py-2 font-bold">{formatEgp(l.line_total_piasters)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {docContext ? (
              <ActivityTimeline entries={mapDocumentTimelineToEntries(docContext.timeline)} />
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {/* Add Supplier Drawer */}
      <Drawer
        open={supDrawerOpen}
        title={editingSupplier ? tx('تعديل بيانات المورد', 'Edit Supplier') : tx('مورد جديد', 'New Supplier')}
        subtitle={tx('بيانات التواصل والشروط الضريبية', 'Contact and tax details')}
        onClose={() => {
          setSupDrawerOpen(false);
          setEditingSupplier(null);
        }}
      >
        <form
          onSubmit={(e) => {
            void handleCreateSupplier(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              اسم المورد / الشركة
            </label>
            <input
              type="text"
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              placeholder="مثال: مصنع الدلتا للملابس"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">رقم الهاتف</label>
            <input
              type="tel"
              value={supPhone}
              onChange={(e) => setSupPhone(e.target.value)}
              placeholder="010xxxxxxxx"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              البطاقة الضريبية (اختياري)
            </label>
            <input
              type="text"
              value={supTaxId}
              onChange={(e) => setSupTaxId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">شروط السداد</label>
            <input
              type="text"
              value={supTerms}
              onChange={(e) => setSupTerms(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setSupDrawerOpen(false)}>
              إلغاء
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={supBusy} loading={supBusy}>
              {supBusy ? 'جاري الحفظ...' : 'حفظ المورد'}
            </Button>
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
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">المورد</label>
              <select
                value={invSupplierId}
                onChange={(e) => setInvSupplierId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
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
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                المخزن المستلم
              </label>
              <select
                value={invWarehouseId}
                onChange={(e) => setInvWarehouseId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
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
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                رقم فاتورة المورد
              </label>
              <input
                type="text"
                value={invNumber}
                onChange={(e) => setInvNumber(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                تاريخ الفاتورة
              </label>
              <input
                type="date"
                value={invDate}
                onChange={(e) => setInvDate(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)] tabular-nums"
                required
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[var(--ink-primary)]">بنود الفاتورة</span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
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
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                إضافة صنف
              </Button>
            </div>

            {invLines.map((line, idx) => (
              <div
                key={idx}
                className="grid items-center gap-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5 sm:grid-cols-12"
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
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold text-[var(--ink-primary)] sm:col-span-5"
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
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1.5 text-center font-bold text-[var(--ink-primary)] tabular-nums sm:col-span-2"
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
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1.5 text-center font-bold text-[var(--ink-primary)] tabular-nums sm:col-span-2"
                />
                <label className="flex items-center justify-center gap-1 font-semibold text-[var(--ink-primary)] sm:col-span-2">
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
                      aria-label="حذف السطر"
                      onClick={() => setInvLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded p-1 text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3.5 tabular-nums">
            <div className="flex justify-between text-[var(--ink-secondary)]">
              <span>إجمالي قيمة البضاعة (يُضاف للمخزون):</span>
              <span className="font-bold text-[var(--ink-primary)]">{formatEgp(totals.net)}</span>
            </div>
            <div className="flex justify-between text-[var(--tone-info-ink)]">
              <span>ضريبة مدخلات المشتريات 14% (تُخصم من الضريبة المستحقة):</span>
              <span className="font-bold">{formatEgp(totals.vat)}</span>
            </div>
            <div className="flex justify-between border-t border-[var(--outline-subtle)] pt-2 text-sm font-extrabold text-[var(--ink-primary)]">
              <span>إجمالي الفاتورة على ذمة المورد:</span>
              <span>{formatEgp(totals.total)}</span>
            </div>
          </div>

          {dupPurchaseWarnings.length > 0 ? (
            <div className="flex items-start gap-2 rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs font-semibold text-[var(--tone-warning-ink)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <div>
                  {tx(
                    'تنبيه: توجد فاتورة مسجلة بنفس الرقم أو نفس المبلغ لهذا المورد!',
                    'Warning: a matching or identical supplier invoice already exists.',
                  )}
                </div>
                <div className="mt-0.5 text-[11px] opacity-80">{dupPurchaseWarnings.join(' • ')}</div>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setInvDrawerOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={previewBusy || !invSupplierId || !invWarehouseId || invLines.length === 0 || totals.total <= 0}
              onClick={() =>
                void handlePreviewLedger('inventory.purchase.recordWithGl', {
                  branch_id:
                    props.bootstrap.warehouses.find((w) => w.id === invWarehouseId)?.branch_id ??
                    activeBranchId,
                  warehouse_id: invWarehouseId,
                  supplier_id: invSupplierId,
                  invoice_number: invNumber.trim() || 'PREVIEW',
                  invoice_date: invDate,
                  created_by: props.user.id,
                  lines: buildDraftApiLines(),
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
              disabled={invBusy || !invSupplierId || !invWarehouseId || totals.total <= 0}
              onClick={() => void recordPurchaseInvoice(true)}
            >
              {tx('حفظ كمسودة', 'Save Draft')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={invBusy || totals.total <= 0}
              loading={invBusy}
            >
              {invBusy ? tx('جاري الترحيل...', 'Saving...') : tx('حفظ الفاتورة', 'Save Invoice')}
            </Button>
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
            <div className="space-y-1 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3.5 tabular-nums">
              <div className="flex justify-between">
                <span>إجمالي الفاتورة:</span>
                <strong>{formatEgp(settleInvoice.total_piasters)}</strong>
              </div>
              <div className="flex justify-between">
                <span>المدفوع سابقاً:</span>
                <strong>{formatEgp(settleInvoice.paid_amount_piasters)}</strong>
              </div>
              <div className="flex justify-between font-bold text-[var(--tone-warning-ink)]">
                <span>المتبقي للسداد:</span>
                <span>
                  {formatEgp(
                    Math.max(0, settleInvoice.total_piasters - settleInvoice.paid_amount_piasters),
                  )}
                </span>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                مبلغ الدفعة (ج.م)
              </label>
              <input
                type="number"
                min="1"
                step="0.01"
                value={settleAmountEgp}
                onChange={(e) => setSettleAmountEgp(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-bold text-[var(--ink-primary)] tabular-nums"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                السداد من حساب
              </label>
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
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                {(
                  ['main_safe', 'cash_drawer', 'instapay', 'mobile_wallet', 'bank_card_pos'] as const
                ).map((role) => (
                  <option key={role} value={role}>
                    {ACCOUNT_ROLE_AR[role]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setSettleInvoice(null)}
              >
                {tx('إلغاء', 'Cancel')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={previewBusy || parseEgpToPiasters(settleAmountEgp) <= 0}
                onClick={() =>
                  void handlePreviewLedger('inventory.purchase.settleWithGl', {
                    purchase_invoice_id: settleInvoice.id,
                    amount_piasters: parseEgpToPiasters(settleAmountEgp),
                    paid_from_account_role: settleAccountRole,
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
                disabled={settleBusy}
                loading={settleBusy}
              >
                {settleBusy ? tx('جاري السداد...', 'Settling...') : tx('تأكيد السداد', 'Confirm Payment')}
              </Button>
            </div>
          </form>
        ) : null}
      </Drawer>

      <LedgerPreviewModal
        open={previewOpen}
        preview={previewResult}
        onClose={() => setPreviewOpen(false)}
      />

      {/* Phase 13: Cancel Purchase Invoice Reason Modal */}
      <Modal
        open={cancelTargetInvoice !== null}
        title={tx('إلغاء فاتورة الشراء', 'Cancel Purchase Invoice')}
        onClose={() => setCancelTargetInvoice(null)}
      >
        <form
          onSubmit={(e) => {
            void handleConfirmCancelInvoice(e);
          }}
          className="space-y-3 text-xs"
        >
          <p className="text-[var(--ink-secondary)]">
            {tx(
              `سيتم عكس حركات المخزون والقيد المحاسبي للفاتورة ${cancelTargetInvoice?.invoice_number ?? ''}.`,
              `Stock movements and GL entries will be reversed for ${cancelTargetInvoice?.invoice_number ?? ''}.`,
            )}
          </p>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('سبب الإلغاء', 'Cancel Reason')}
            </label>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder={tx('مثال: خطأ في الأسعار أو الكمية', 'Reason for cancellation')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setCancelTargetInvoice(null)}>
              {tx('رجوع', 'Back')}
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={cancelBusy || !cancelReason.trim()}
              loading={cancelBusy}
            >
              {tx('إلغاء', 'Cancel')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
