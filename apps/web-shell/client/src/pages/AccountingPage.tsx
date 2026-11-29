import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Download,
  Eye,
  FileSpreadsheet,
  KeyRound,
  Lock,
  Plus,
  Receipt,
  RefreshCw,
  Scale,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { HorizontalBarChart, PaymentDonutChart } from '../components/Charts';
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
  FilterBar,
  Modal,
  PageHeader,
  StatCard,
  type DataTableColumn,
} from '../components/UiPrimitives';
import {
  apiGet,
  callKernelAction,
  fetchDocumentContext,
  mapDocumentTimelineToEntries,
  previewLedgerActionApi,
  type LedgerPreviewResultDto,
} from '../lib/api';
import { isBootstrapPluginEnabled } from '../lib/uxHelpers';
import {
  ACCOUNT_ROLE_AR,
  ACCOUNT_TYPE_AR,
  PAYMENT_METHOD_AR,
  formatDateShort,
  formatEgp,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AccountBalanceLine,
  AccountingOverviewData,
  AuthUser,
  BootstrapData,
  DocumentContextResponse,
  NavRoute,
} from '../lib/types';

type AccountingTabId = 'pnl' | 'expenses' | 'trial' | 'journals' | 'operations';

function normalizeAccountingTab(raw?: string): AccountingTabId {
  if (
    raw === 'expenses' ||
    raw === 'trial' ||
    raw === 'journals' ||
    raw === 'pnl' ||
    raw === 'operations'
  ) {
    return raw;
  }
  return 'pnl';
}

export function AccountingPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeTab?: string;
  onTabChange?: (tab: AccountingTabId) => void;
  onNavigate?: (target: NavRoute | `/${string}`) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { t, tx } = useI18n();
  const todayStr = new Date().toISOString().slice(0, 10);
  const monthStartStr = `${todayStr.slice(0, 7)}-01`;

  const [tab, setTab] = useState<AccountingTabId>(() => normalizeAccountingTab(props.activeTab));
  const [fromDate, setFromDate] = useState<string>(monthStartStr);
  const [toDate, setToDate] = useState<string>(todayStr);
  const [overview, setOverview] = useState<AccountingOverviewData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [nonZeroOnly, setNonZeroOnly] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');

  // Inspect Journal Entry Drawer
  const [selectedJournalId, setSelectedJournalId] = useState<string | null>(null);
  const [journalContext, setJournalContext] = useState<DocumentContextResponse | null>(null);
  const [journalContextLoading, setJournalContextLoading] = useState<boolean>(false);

  // Record Expense Drawer
  const [expDrawerOpen, setExpDrawerOpen] = useState<boolean>(false);
  const [expCategoryId, setExpCategoryId] = useState<string>(
    props.bootstrap.expense_categories[0]?.id ?? '',
  );
  const [expAmountEgp, setExpAmountEgp] = useState<string>('');
  const [expPaidFrom, setExpPaidFrom] = useState<
    'cash_drawer' | 'main_safe' | 'instapay' | 'mobile_wallet' | 'bank_card_pos'
  >('cash_drawer');
  const [expNotes, setExpNotes] = useState<string>('');
  const [expBusy, setExpBusy] = useState<boolean>(false);
  const [expPinOpen, setExpPinOpen] = useState<boolean>(false);

  // New Expense Category Modal
  const [catModalOpen, setCatModalOpen] = useState<boolean>(false);
  const [newExpCatName, setNewExpCatName] = useState<string>('');
  const [newExpCatAccountId, setNewExpCatAccountId] = useState<string>('acc_6010');

  // Phase 10: Dry-Run Ledger Preview Modal
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);
  const [previewResult, setPreviewResult] = useState<LedgerPreviewResultDto | null>(null);
  const [previewBusy, setPreviewBusy] = useState<boolean>(false);

  // Phase 10: Manual Journal Entry (`accounting.journal.post`)
  const [jeDate, setJeDate] = useState<string>(todayStr);
  const [jeDescription, setJeDescription] = useState<string>('');
  const [jeLines, setJeLines] = useState<
    Array<{ account_id: string; debit_egp: string; credit_egp: string; memo: string }>
  >(() => [
    { account_id: 'acc_1020', debit_egp: '', credit_egp: '', memo: '' },
    { account_id: 'acc_3010', debit_egp: '', credit_egp: '', memo: '' },
  ]);
  const [jeBusy, setJeBusy] = useState<boolean>(false);

  // Phase 10: Safe / Wallet Transfer (`accounting.safe.transfer`)
  const [transferFromRole, setTransferFromRole] = useState<string>('cash_drawer');
  const [transferToRole, setTransferToRole] = useState<string>('main_safe');
  const [transferAmountEgp, setTransferAmountEgp] = useState<string>('');
  const [transferDate, setTransferDate] = useState<string>(todayStr);
  const [transferDesc, setTransferDesc] = useState<string>('');
  const [transferBusy, setTransferBusy] = useState<boolean>(false);

  // Phase 10: Opening Balances (`accounting.openingBalance.set` — Owner + Owner PIN)
  const [openBalAccountId, setOpenBalAccountId] = useState<string>('acc_1020');
  const [openBalContraId, setOpenBalContraId] = useState<string>('acc_3010');
  const [openBalAmountEgp, setOpenBalAmountEgp] = useState<string>('');
  const [openBalDate, setOpenBalDate] = useState<string>(monthStartStr);
  const [openBalDesc, setOpenBalDesc] = useState<string>('');
  const [openBalPin, setOpenBalPin] = useState<string>('');
  const [openBalBusy, setOpenBalBusy] = useState<boolean>(false);

  const reportsPluginEnabled = isBootstrapPluginEnabled(
    props.bootstrap,
    'nexcore.plugin.nexreports',
  );
  const canPostJournals = props.user.role_code === 'owner' || props.user.role_code === 'accountant';
  const isOwnerUser = props.user.role_code === 'owner';

  useEffect(() => {
    if (props.activeTab) {
      setTab(normalizeAccountingTab(props.activeTab));
    }
  }, [props.activeTab]);

  const selectTab = (next: AccountingTabId): void => {
    setTab(next);
    props.onTabChange?.(next);
  };

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeBranch = props.bootstrap.branches.find((b) => b.id === activeBranchId);
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const loadOverview = async (): Promise<void> => {
    setLoading(true);
    try {
      const year = Number.parseInt(toDate.slice(0, 4), 10) || new Date().getFullYear();
      const month = Number.parseInt(toDate.slice(5, 7), 10) || new Date().getMonth() + 1;
      const res = await apiGet<{ ok: boolean; error?: string } & AccountingOverviewData>(
        `/api/accounting/overview?branch_id=${encodeURIComponent(activeBranchId)}&from_date=${encodeURIComponent(fromDate)}&to_date=${encodeURIComponent(toDate)}&year=${year}&month=${month}`,
      );
      setOverview({
        branch_id: res.branch_id,
        from_date: res.from_date,
        to_date: res.to_date,
        year: res.year,
        month: res.month,
        balances: res.balances,
        pnl: res.pnl,
        vat: res.vat,
        expenses: res.expenses,
        periods: res.periods,
        journal_entries: res.journal_entries,
        payment_breakdown: res.payment_breakdown,
      });
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, [activeBranchId, fromDate, toDate]);

  useEffect(() => {
    if (!selectedJournalId) {
      setJournalContext(null);
      return;
    }
    let cancelled = false;
    setJournalContextLoading(true);
    void (async () => {
      try {
        const ctx = await fetchDocumentContext('journal_entry', selectedJournalId);
        if (!cancelled) setJournalContext(ctx);
      } catch {
        if (!cancelled) setJournalContext(null);
      } finally {
        if (!cancelled) setJournalContextLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedJournalId]);

  const submitExpense = async (approval?: ManagerPinApproval): Promise<void> => {
    const openShift = props.bootstrap.open_shift;
    if (!openShift) {
      props.notify('error', 'يلزم فتح وردية بالفرع أولاً لتسجيل مصروف تشغيلي.');
      return;
    }
    const amtPiasters = parseEgpToPiasters(expAmountEgp);
    if (amtPiasters <= 0) return;

    const drawerCap = activeBranch?.drawer_expense_max_piasters ?? 50000;
    if (expPaidFrom === 'cash_drawer' && amtPiasters > drawerCap && !approval) {
      setExpPinOpen(true);
      return;
    }

    setExpBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.expense.record',
        payload: {
          branch_id: activeBranchId,
          shift_id: openShift.id,
          category_id: expCategoryId || props.bootstrap.expense_categories[0]?.id,
          amount_piasters: amtPiasters,
          paid_from_account_role: expPaidFrom,
          approved_by_user_id: approval?.approverUserId,
          notes: expNotes.trim() || undefined,
          entry_date: todayStr,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
        overrideByUserId: approval?.approverUserId,
        managerPin: approval?.pin,
        reason: approval?.reason,
      });

      setExpPinOpen(false);
      setExpDrawerOpen(false);
      setExpAmountEgp('');
      setExpNotes('');
      props.notify('success', 'تم تسجيل المصروف وترحيل القيد المحاسبي بنجاح.');
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setExpBusy(false);
    }
  };

  const runLedgerPreview = async (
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

  const buildManualJournalPayload = (): Record<string, unknown> => ({
    branch_id: activeBranchId,
    entry_date: jeDate || todayStr,
    description: jeDescription.trim() || tx('قيد يومي يدوي', 'Manual Journal Entry'),
    lines: jeLines.map((line) => ({
      account_id: line.account_id,
      debit_piasters: parseEgpToPiasters(line.debit_egp),
      credit_piasters: parseEgpToPiasters(line.credit_egp),
      memo: line.memo.trim() || null,
    })),
  });

  const handlePostManualJournal = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canPostJournals) {
      props.notify('error', tx('الصلاحية للمالك أو المحاسب فقط.', 'Owner or accountant only.'));
      return;
    }
    setJeBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.journal.post',
        payload: buildManualJournalPayload(),
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setJeDescription('');
      setJeLines([
        { account_id: 'acc_1020', debit_egp: '', credit_egp: '', memo: '' },
        { account_id: 'acc_3010', debit_egp: '', credit_egp: '', memo: '' },
      ]);
      props.notify('success', tx('تم ترحيل القيد بنجاح.', 'Journal entry posted.'));
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setJeBusy(false);
    }
  };

  const buildSafeTransferPayload = (): Record<string, unknown> => ({
    branch_id: activeBranchId,
    from_account_role: transferFromRole,
    to_account_role: transferToRole,
    amount_piasters: parseEgpToPiasters(transferAmountEgp),
    entry_date: transferDate || todayStr,
    description: transferDesc.trim() || undefined,
  });

  const handlePostSafeTransfer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canPostJournals) {
      props.notify('error', tx('الصلاحية للمالك أو المحاسب فقط.', 'Owner or accountant only.'));
      return;
    }
    setTransferBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.safe.transfer',
        payload: buildSafeTransferPayload(),
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setTransferAmountEgp('');
      setTransferDesc('');
      props.notify('success', tx('تم التحويل بين الخزائن بنجاح.', 'Safe transfer posted.'));
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setTransferBusy(false);
    }
  };

  const buildOpeningBalancePayload = (includePin: boolean): Record<string, unknown> => {
    const trimmedAmt = openBalAmountEgp.trim();
    const signedPiasters = trimmedAmt.startsWith('-')
      ? -parseEgpToPiasters(trimmedAmt.slice(1))
      : parseEgpToPiasters(trimmedAmt);
    return {
      branch_id: activeBranchId,
      account_id: openBalAccountId,
      contra_equity_account_id: openBalContraId,
      amount_piasters: signedPiasters,
      as_of_date: openBalDate || monthStartStr,
      description: openBalDesc.trim() || undefined,
      ...(includePin && openBalPin.trim() ? { owner_pin: openBalPin.trim() } : {}),
    };
  };

  const handleSetOpeningBalance = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!isOwnerUser) {
      props.notify('error', tx('الأرصدة الافتتاحية للمالك فقط.', 'Owner access only.'));
      return;
    }
    if (!openBalPin.trim()) {
      props.notify('error', tx('يلزم إدخال رقم PIN المالك.', 'Owner PIN required.'));
      return;
    }
    setOpenBalBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.openingBalance.set',
        payload: buildOpeningBalancePayload(true),
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setOpenBalAmountEgp('');
      setOpenBalDesc('');
      setOpenBalPin('');
      props.notify('success', tx('تم حفظ الرصيد الافتتاحي.', 'Opening balance saved.'));
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setOpenBalBusy(false);
    }
  };

  const handleCreateExpCategory = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!newExpCatName.trim()) return;
    try {
      const res = await callKernelAction<{ id: string; name: string }>({
        action: 'accounting.expenseCategory.create',
        payload: {
          name: newExpCatName.trim(),
          account_id: newExpCatAccountId,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setExpCategoryId(res.id);
      setNewExpCatName('');
      setCatModalOpen(false);
      props.notify('success', `تم إضافة فئة المصروف "${res.name}".`);
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleClosePeriod = async (): Promise<void> => {
    const year = Number.parseInt(toDate.slice(0, 4), 10) || new Date().getFullYear();
    const month = Number.parseInt(toDate.slice(5, 7), 10) || new Date().getMonth() + 1;
    try {
      await callKernelAction({
        action: 'accounting.period.close',
        payload: {
          branch_id: activeBranchId,
          year,
          month,
          closed_by_user_id: props.user.id,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', `تم إقفال الفترة المحاسبية (${year}-${month}) بنجاح.`);
      await loadOverview();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const exportXlsxHref = `/api/accounting/export?branch_id=${encodeURIComponent(activeBranchId)}&from_date=${encodeURIComponent(fromDate)}&to_date=${encodeURIComponent(toDate)}&format=xlsx`;
  const exportCsvHref = `/api/accounting/export?branch_id=${encodeURIComponent(activeBranchId)}&from_date=${encodeURIComponent(fromDate)}&to_date=${encodeURIComponent(toDate)}&format=csv`;

  const displayedAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (overview?.balances.accounts ?? []).filter((a) => {
      if (nonZeroOnly && a.total_debit_piasters === 0 && a.total_credit_piasters === 0) {
        return false;
      }
      if (!q) return true;
      return a.name.toLowerCase().includes(q) || a.code.toLowerCase().includes(q);
    });
  }, [overview?.balances.accounts, nonZeroOnly, search]);

  const operatingExpensesOnly = Math.max(
    0,
    (overview?.pnl.total_expense_piasters ?? 0) - (overview?.pnl.cogs_piasters ?? 0),
  );

  type ExpenseRow = AccountingOverviewData['expenses'][number];
  const expenseColumns: DataTableColumn<ExpenseRow>[] = [
    {
      key: 'created_at',
      header: 'التاريخ',
      sortable: true,
      sortValue: (e) => e.created_at,
      render: (exp) => (
        <span className="text-[var(--ink-secondary)]">{formatDateShort(exp.created_at)}</span>
      ),
    },
    {
      key: 'category_name',
      header: 'الفئة',
      sortable: true,
      sortValue: (e) => e.category_name,
      render: (exp) => <span className="font-bold text-[var(--ink-primary)]">{exp.category_name}</span>,
    },
    {
      key: 'amount_piasters',
      header: 'المبلغ',
      numeric: true,
      sortable: true,
      sortValue: (e) => e.amount_piasters,
      render: (exp) => (
        <span className="font-extrabold text-[var(--tone-danger-ink)]">
          {formatEgp(exp.amount_piasters)}
        </span>
      ),
    },
    {
      key: 'paid_from',
      header: 'سُدّد من',
      render: (exp) => (
        <span className="text-[var(--ink-secondary)]">
          {ACCOUNT_ROLE_AR[exp.paid_from_account_role] ?? exp.paid_from_account_role}
        </span>
      ),
    },
    {
      key: 'notes',
      header: 'الملاحظات',
      render: (exp) => <span className="text-[var(--ink-secondary)]">{exp.notes ?? '—'}</span>,
    },
    {
      key: 'created_by',
      header: 'بواسطة',
      render: (exp) => (
        <span className="text-[var(--ink-secondary)]">{exp.created_by_name ?? '—'}</span>
      ),
    },
  ];

  const trialColumns: DataTableColumn<AccountBalanceLine>[] = [
    {
      key: 'code',
      header: 'الكود',
      numeric: true,
      sortable: true,
      sortValue: (a) => a.code,
      render: (acc) => <span className="font-bold text-[var(--ink-secondary)]">{acc.code}</span>,
    },
    {
      key: 'name',
      header: 'اسم الحساب',
      sortable: true,
      sortValue: (a) => a.name,
      render: (acc) => <span className="font-bold text-[var(--ink-primary)]">{acc.name}</span>,
    },
    {
      key: 'account_type',
      header: 'النوع',
      render: (acc) => (
        <span className="text-[var(--ink-secondary)]">
          {ACCOUNT_TYPE_AR[acc.account_type] ?? acc.account_type}
        </span>
      ),
    },
    {
      key: 'debit',
      header: 'إجمالي مدين',
      numeric: true,
      sortable: true,
      sortValue: (a) => a.total_debit_piasters,
      render: (acc) => (
        <span className="text-[var(--ink-secondary)]">{formatEgp(acc.total_debit_piasters)}</span>
      ),
    },
    {
      key: 'credit',
      header: 'إجمالي دائن',
      numeric: true,
      sortable: true,
      sortValue: (a) => a.total_credit_piasters,
      render: (acc) => (
        <span className="text-[var(--ink-secondary)]">{formatEgp(acc.total_credit_piasters)}</span>
      ),
    },
    {
      key: 'net',
      header: 'الرصيد الصافي',
      numeric: true,
      sortable: true,
      sortValue: (a) => a.net_balance_piasters,
      render: (acc) => (
        <span className="font-extrabold text-[var(--ink-primary)]">
          {formatEgp(acc.net_balance_piasters)}
        </span>
      ),
    },
  ];

  const inspectedJournal = useMemo(
    () => (overview?.journal_entries ?? []).find((j) => j.id === selectedJournalId) ?? null,
    [overview?.journal_entries, selectedJournalId],
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('accountingTitle')}
        subtitle={tx('دليل الحسابات والقيود اليومية والمصروفات والضريبة', 'Chart of accounts, journals, expenses, and VAT')}
        actions={
          <>
            <a
              href={exportXlsxHref}
              download
              className="inline-flex min-h-[var(--control-height)] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-1.5 text-xs font-bold text-[var(--tone-success-ink)] hover:opacity-90"
            >
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              <span>{t('exportExcel')}</span>
            </a>
            <a
              href={exportCsvHref}
              download
              className="inline-flex min-h-[var(--control-height)] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{t('exportCsv')}</span>
            </a>
            {reportsPluginEnabled ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => props.onNavigate?.('reports')}
                icon={<BarChart3 className="h-4 w-4" aria-hidden="true" />}
              >
                {tx('التقارير المالية', 'Open Reports')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setExpCategoryId(props.bootstrap.expense_categories[0]?.id ?? '');
                setExpDrawerOpen(true);
              }}
              icon={<Plus className="h-4 w-4" aria-hidden="true" />}
            >
              {tx('مصروف جديد', 'Add Expense')}
            </Button>
          </>
        }
      />

      {/* Date Range & Balance Verification Strip */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[var(--ink-secondary)]">الفترة من:</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold text-[var(--ink-primary)] tabular-nums"
            />
            <span className="font-semibold text-[var(--ink-secondary)]">إلى:</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold text-[var(--ink-primary)] tabular-nums"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadOverview()}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              تحديث
            </Button>
          </div>

          {overview ? (
            <Badge tone={overview.balances.is_balanced ? 'success' : 'danger'}>
              {overview.balances.is_balanced
                ? 'ميزان المراجعة متزن 100% (المدين = الدائن)'
                : 'يوجد فرق في الميزان!'}
            </Badge>
          ) : null}
        </div>
      </Card>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[var(--outline-subtle)] pb-3">
        {(
          [
            { id: 'pnl', label: tx('الأرباح والخسائر وضريبة 14%', 'P&L & 14% VAT') },
            {
              id: 'expenses',
              label: tx(
                `المصروفات اليومية (${overview?.expenses.length ?? 0})`,
                `Expenses (${overview?.expenses.length ?? 0})`,
              ),
            },
            { id: 'trial', label: tx('ميزان المراجعة (35 حساب)', 'Trial Balance (35)') },
            { id: 'journals', label: tx('سجل القيود والفترات', 'Journals & Periods') },
            { id: 'operations', label: tx('عمليات محاسبية', 'Accounting Ops') },
          ] as const
        ).map((t) => (
          <Button
            key={t.id}
            type="button"
            variant={tab === t.id ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => selectTab(t.id)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {tab === 'pnl' ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="صافي الإيرادات"
              value={formatEgp(overview?.pnl.total_revenue_piasters ?? 0)}
              icon={<TrendingUp className="h-5 w-5" />}
              tone="info"
            />
            <StatCard
              label="تكلفة البضاعة المباعة (COGS)"
              value={formatEgp(overview?.pnl.cogs_piasters ?? 0)}
              icon={<Scale className="h-5 w-5" />}
              tone="neutral"
            />
            <StatCard
              label="المصروفات التشغيلية والخصومات"
              value={formatEgp(operatingExpensesOnly)}
              icon={<Receipt className="h-5 w-5" />}
              tone="warning"
            />
            <StatCard
              label="صافي الربح"
              value={formatEgp(overview?.pnl.net_profit_piasters ?? 0)}
              icon={<BookOpen className="h-5 w-5" />}
              tone={(overview?.pnl.net_profit_piasters ?? 0) >= 0 ? 'success' : 'danger'}
            />
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    إقرار ضريبة القيمة المضافة (14% VAT)
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    ضريبة المخرجات من فواتير البيع ناقص ضريبة المدخلات من فواتير المشتريات
                  </p>
                </div>
                <Badge tone="info">
                  شهر {overview?.month ?? '-'}/{overview?.year ?? '-'}
                </Badge>
              </div>
              <div className="space-y-2.5 text-xs tabular-nums">
                <div className="flex justify-between rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-3">
                  <span className="font-semibold text-[var(--ink-secondary)]">
                    المبيعات الخاضعة للضريبة:
                  </span>
                  <strong className="text-[var(--ink-primary)]">
                    {formatEgp(overview?.vat.taxable_revenue_piasters ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-3">
                  <span className="font-semibold text-[var(--ink-secondary)]">
                    ضريبة المخرجات (المبيعات):
                  </span>
                  <strong className="text-[var(--tone-danger-ink)]">
                    {formatEgp(overview?.vat.net_vat_output_piasters ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-3">
                  <span className="font-semibold text-[var(--ink-secondary)]">
                    ضريبة المدخلات (المشتريات):
                  </span>
                  <strong className="text-[var(--tone-success-ink)]">
                    -{formatEgp(overview?.vat.net_vat_input_piasters ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between rounded-[var(--radius-card)] border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] p-3.5 text-sm font-extrabold text-[var(--tone-info-ink)]">
                  <span>صافي الضريبة المستحقة لمصلحة الضرائب:</span>
                  <span>{formatEgp(overview?.vat.net_vat_payable_piasters ?? 0)}</span>
                </div>
              </div>
            </Card>

            <Card className="space-y-5 p-5">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  مقارنة الإيرادات مقابل التكاليف
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">خلال الفترة المختارة</p>
              </div>
              <HorizontalBarChart
                items={[
                  {
                    label: 'صافي الإيرادات',
                    value: Math.max(0, overview?.pnl.total_revenue_piasters ?? 0),
                    formattedValue: formatEgp(overview?.pnl.total_revenue_piasters ?? 0),
                    colorClass: 'bg-[var(--ink-primary)]',
                  },
                  {
                    label: 'تكلفة البضاعة المباعة',
                    value: Math.max(0, overview?.pnl.cogs_piasters ?? 0),
                    formattedValue: formatEgp(overview?.pnl.cogs_piasters ?? 0),
                    colorClass: 'bg-[var(--tone-warning-ink)]',
                  },
                  {
                    label: 'المصروفات التشغيلية',
                    value: operatingExpensesOnly,
                    formattedValue: formatEgp(operatingExpensesOnly),
                    colorClass: 'bg-[var(--tone-danger-ink)]',
                  },
                ]}
              />
              <div className="border-t border-[var(--outline-subtle)] pt-4">
                <h4 className="mb-3 text-xs font-bold text-[var(--ink-primary)]">
                  توزيع تحصيل المبيعات
                </h4>
                <PaymentDonutChart
                  slices={(overview?.payment_breakdown ?? []).map((p, idx) => ({
                    label: PAYMENT_METHOD_AR[p.payment_method] ?? p.payment_method,
                    valuePiasters: Number(p.total_piasters),
                    color: ['#171717', '#0369a1', '#146c43', '#9a3412'][idx % 4] ?? '#171717',
                  }))}
                />
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === 'expenses' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              سجل المصروفات اليومية للفرع
            </h3>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setCatModalOpen(true)}>
                + فئة مصروف جديدة
              </Button>
              <Button type="button" variant="primary" size="sm" onClick={() => setExpDrawerOpen(true)}>
                + تسجيل مصروف
              </Button>
            </div>
          </div>

          <DataTable
            columns={expenseColumns}
            rows={overview?.expenses ?? []}
            getRowKey={(e) => e.id}
            caption="سجل المصروفات اليومية"
            emptyTitle="لا توجد مصروفات مسجلة في هذا الفرع حتى الآن"
            emptyDescription="سجّل مصروفاً تشغيلياً ليتم ترحيله تلقائياً لدفتر الأستاذ."
          />
        </div>
      ) : null}

      {tab === 'trial' ? (
        <div className="space-y-4">
          <FilterBar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="بحث بكود الحساب أو اسمه..."
            activeChip={nonZeroOnly ? 'active' : 'all'}
            onChipChange={(chip) => setNonZeroOnly(chip === 'active')}
            hasActiveFilters={nonZeroOnly}
            onReset={() => {
              setSearch('');
              setNonZeroOnly(false);
            }}
            chips={[
              { id: 'all', label: 'كل الحسابات (35)', count: overview?.balances.accounts.length ?? 0 },
              { id: 'active', label: 'ذات الحركات فقط' },
            ]}
            extra={
              overview ? (
                <div className="text-xs text-[var(--ink-secondary)] tabular-nums">
                  مدين: <strong>{formatEgp(overview.balances.total_debits_piasters)}</strong> | دائن:{' '}
                  <strong>{formatEgp(overview.balances.total_credits_piasters)}</strong>
                </div>
              ) : null
            }
          />

          <DataTable
            columns={trialColumns}
            rows={displayedAccounts}
            getRowKey={(a) => a.account_id}
            caption="ميزان المراجعة"
          />
        </div>
      ) : null}

      {tab === 'journals' ? (
        <div className="space-y-5">
          <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                الفترات المحاسبية وإقفال الشهر
              </h3>
              <p className="text-[var(--ink-muted)]">
                بمجرد إقفال الشهر، يُمنع التعديل أو الترحيل المباشر عليه للحفاظ على الميزانية.
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => void handleClosePeriod()}
              icon={<Lock className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              إقفال شهر {toDate.slice(0, 7)} الآن
            </Button>
          </Card>

          <Card className="space-y-4 p-5">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              أحدث القيود اليومية التلقائية
            </h3>
            {!overview || overview.journal_entries.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">لا توجد قيود مسجلة بالفرع حتى الآن.</p>
            ) : (
              <div className="space-y-3">
                {overview.journal_entries.map((je) => (
                  <button
                    key={je.id}
                    type="button"
                    onClick={() => setSelectedJournalId(je.id)}
                    className="block w-full rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-3.5 text-right text-xs transition-colors hover:border-[var(--outline-strong)] hover:bg-[var(--surface-subtle)]"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--outline-subtle)] pb-2">
                      <div>
                        <span className="font-extrabold text-[var(--tone-info-ink)] tabular-nums">
                          {je.entry_number}
                        </span>
                        <span className="mr-2 font-bold text-[var(--ink-primary)]">
                          {je.description}
                        </span>
                      </div>
                      <span className="text-[var(--ink-muted)] tabular-nums">{je.entry_date}</span>
                    </div>
                    <div className="space-y-1 tabular-nums">
                      {je.lines.map((line) => (
                        <div key={line.id} className="flex items-center justify-between gap-3">
                          <span className="text-[var(--ink-secondary)]">
                            <strong className="text-[var(--ink-muted)]">{line.account_code}</strong>{' '}
                            {line.account_name}
                          </span>
                          <div className="flex gap-4">
                            <span
                              className={
                                line.debit_piasters > 0
                                  ? 'font-bold text-[var(--tone-success-ink)]'
                                  : 'text-[var(--ink-muted)]'
                              }
                            >
                              مدين: {formatEgp(line.debit_piasters)}
                            </span>
                            <span
                              className={
                                line.credit_piasters > 0
                                  ? 'font-bold text-[var(--tone-danger-ink)]'
                                  : 'text-[var(--ink-muted)]'
                              }
                            >
                              دائن: {formatEgp(line.credit_piasters)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {tab === 'operations' ? (
        <div className="space-y-6">
          <div className="grid gap-6 xl:grid-cols-2">
            {/* Manual Journal Entry */}
            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('قيد يومي يدوي', 'Manual Journal Entry')}
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {tx('متوازن بالكامل ومتاح للمالك أو المحاسب', 'Balanced entry for owner or accountant')}
                  </p>
                </div>
                <Badge tone={canPostJournals ? 'info' : 'warning'}>
                  {canPostJournals ? tx('متاح', 'Authorized') : tx('للمحاسب/المالك', 'Restricted')}
                </Badge>
              </div>
              <form
                onSubmit={(e) => {
                  void handlePostManualJournal(e);
                }}
                className="space-y-3 text-xs"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('تاريخ القيد', 'Entry Date')}
                    </label>
                    <input
                      type="date"
                      value={jeDate}
                      onChange={(e) => setJeDate(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('البيان العام', 'Description')}
                    </label>
                    <input
                      type="text"
                      value={jeDescription}
                      onChange={(e) => setJeDescription(e.target.value)}
                      placeholder={tx('تسوية أو قيد مصروفات', 'Adjustment description')}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  {jeLines.map((line, idx) => (
                    <div
                      key={idx}
                      className="grid gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2 sm:grid-cols-12"
                    >
                      <select
                        value={line.account_id}
                        onChange={(e) =>
                          setJeLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, account_id: e.target.value } : row,
                            ),
                          )
                        }
                        className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold sm:col-span-5"
                      >
                        {props.bootstrap.accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} — {a.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.debit_egp}
                        onChange={(e) =>
                          setJeLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx
                                ? { ...row, debit_egp: e.target.value, credit_egp: e.target.value ? '' : row.credit_egp }
                                : row,
                            ),
                          )
                        }
                        placeholder={tx('مدين', 'Debit')}
                        className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 tabular-nums sm:col-span-3"
                      />
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.credit_egp}
                        onChange={(e) =>
                          setJeLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx
                                ? { ...row, credit_egp: e.target.value, debit_egp: e.target.value ? '' : row.debit_egp }
                                : row,
                            ),
                          )
                        }
                        placeholder={tx('دائن', 'Credit')}
                        className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 tabular-nums sm:col-span-3"
                      />
                      <button
                        type="button"
                        disabled={jeLines.length <= 2}
                        onClick={() =>
                          setJeLines((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                        }
                        className="inline-flex items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-1.5 text-[var(--ink-muted)] hover:text-[var(--tone-danger-ink)] disabled:opacity-40 sm:col-span-1"
                        title={tx('حذف السطر', 'Remove line')}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      setJeLines((prev) => [
                        ...prev,
                        { account_id: 'acc_1020', debit_egp: '', credit_egp: '', memo: '' },
                      ])
                    }
                    icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('إضافة سطر', 'Add Line')}
                  </Button>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={previewBusy}
                      onClick={() =>
                        void runLedgerPreview('accounting.journal.post', buildManualJournalPayload())
                      }
                      icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      {tx('معاينة القيد', 'Preview Ledger')}
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={jeBusy || !canPostJournals}
                      loading={jeBusy}
                    >
                      {tx('ترحيل القيد', 'Post Entry')}
                    </Button>
                  </div>
                </div>
              </form>
            </Card>

            {/* Safe & Electronic Wallet Transfer */}
            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('تحويل بين الخزائن والمحافظ', 'Safe & Wallet Transfer')}
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {tx('توريد من الدرج للخزنة الرئيسية أو البنوك', 'Move funds between drawer, safe, and bank')}
                  </p>
                </div>
                <ArrowLeftRight className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              </div>
              <form
                onSubmit={(e) => {
                  void handlePostSafeTransfer(e);
                }}
                className="space-y-3 text-xs"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('من حساب', 'From Account')}
                    </label>
                    <select
                      value={transferFromRole}
                      onChange={(e) => setTransferFromRole(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                    >
                      <option value="cash_drawer">{tx('درج الكاشير', 'Cash Drawer')}</option>
                      <option value="main_safe">{tx('الخزنة الرئيسية', 'Main Safe')}</option>
                      <option value="bank_card_pos">{tx('الفيزا / البنك', 'Bank / Card')}</option>
                      <option value="mobile_wallet">{tx('محفظة إلكترونية', 'Mobile Wallet')}</option>
                      <option value="instapay">{tx('إنستاباي', 'InstaPay')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('إلى حساب', 'To Account')}
                    </label>
                    <select
                      value={transferToRole}
                      onChange={(e) => setTransferToRole(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                    >
                      <option value="main_safe">{tx('الخزنة الرئيسية', 'Main Safe')}</option>
                      <option value="cash_drawer">{tx('درج الكاشير', 'Cash Drawer')}</option>
                      <option value="bank_card_pos">{tx('الفيزا / البنك', 'Bank / Card')}</option>
                      <option value="mobile_wallet">{tx('محفظة إلكترونية', 'Mobile Wallet')}</option>
                      <option value="instapay">{tx('إنستاباي', 'InstaPay')}</option>
                    </select>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('المبلغ (ج.م)', 'Amount (EGP)')}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={transferAmountEgp}
                      onChange={(e) => setTransferAmountEgp(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-bold tabular-nums"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('التاريخ', 'Date')}
                    </label>
                    <input
                      type="date"
                      value={transferDate}
                      onChange={(e) => setTransferDate(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('ملاحظات', 'Notes')}
                  </label>
                  <input
                    type="text"
                    value={transferDesc}
                    onChange={(e) => setTransferDesc(e.target.value)}
                    placeholder={tx('سبب التحويل', 'Transfer note')}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={previewBusy}
                    onClick={() =>
                      void runLedgerPreview('accounting.safe.transfer', buildSafeTransferPayload())
                    }
                    icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('معاينة القيد', 'Preview Ledger')}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={transferBusy || !canPostJournals}
                    loading={transferBusy}
                  >
                    {tx('تحويل المبلغ', 'Transfer Funds')}
                  </Button>
                </div>
              </form>
            </Card>
          </div>

          {/* Opening Balances (Owner + Owner PIN only) */}
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('الأرصدة الافتتاحية للحسابات', 'Account Opening Balances')}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {tx('تُقفل برقم PIN المالك لضمان سلامة الميزانية الافتتاحية', 'Secured with Owner PIN to protect initial balances')}
                </p>
              </div>
              <Badge tone={isOwnerUser ? 'success' : 'warning'}>
                <KeyRound className="mr-1 inline h-3 w-3" aria-hidden="true" />
                {isOwnerUser ? tx('صلاحية المالك مفعلة', 'Owner Ready') : tx('للمالك فقط', 'Owner Only')}
              </Badge>
            </div>
            <form
              onSubmit={(e) => {
                void handleSetOpeningBalance(e);
              }}
              className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-5"
            >
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الحساب المستهدف', 'Target Account')}
                </label>
                <select
                  value={openBalAccountId}
                  onChange={(e) => setOpenBalAccountId(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                >
                  {props.bootstrap.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الحساب المقابل', 'Contra Equity')}
                </label>
                <select
                  value={openBalContraId}
                  onChange={(e) => setOpenBalContraId(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                >
                  {props.bootstrap.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الرصيد (ج.م)', 'Amount (EGP)')}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={openBalAmountEgp}
                  onChange={(e) => setOpenBalAmountEgp(e.target.value)}
                  placeholder="10000"
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-bold tabular-nums"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('تاريخ الافتتاح', 'As Of Date')}
                </label>
                <input
                  type="date"
                  value={openBalDate}
                  onChange={(e) => setOpenBalDate(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('PIN المالك', 'Owner PIN')}
                </label>
                <input
                  type="password"
                  value={openBalPin}
                  onChange={(e) => setOpenBalPin(e.target.value)}
                  placeholder="••••"
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <input
                  type="text"
                  value={openBalDesc}
                  onChange={(e) => setOpenBalDesc(e.target.value)}
                  placeholder={tx('بيان الرصيد الافتتاحي', 'Opening balance description')}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                />
              </div>
              <div className="flex justify-end gap-2 lg:col-span-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={previewBusy}
                  onClick={() =>
                    void runLedgerPreview(
                      'accounting.openingBalance.set',
                      buildOpeningBalancePayload(false),
                    )
                  }
                  icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  {tx('معاينة القيد', 'Preview Ledger')}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={openBalBusy || !isOwnerUser}
                  loading={openBalBusy}
                >
                  {tx('حفظ الرصيد', 'Save Balance')}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {/* Inspect Journal Entry Drawer (Connections + Activity Timeline) */}
      <Drawer
        open={inspectedJournal !== null}
        title={`تفاصيل القيد ${inspectedJournal?.entry_number ?? ''}`}
        subtitle={inspectedJournal?.description}
        onClose={() => setSelectedJournalId(null)}
        wide
      >
        {inspectedJournal ? (
          <div className="space-y-4 text-xs">
            {journalContextLoading ? (
              <div className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-[var(--ink-muted)]">
                جارٍ تحميل السجلات المرتبطة...
              </div>
            ) : journalContext ? (
              <ConnectionsBar
                connections={journalContext.connections}
                onNavigate={(conn) => props.onNavigate?.(conn.route as `/${string}`)}
              />
            ) : null}

            {journalContext ? (
              <ActivityTimeline entries={mapDocumentTimelineToEntries(journalContext.timeline)} />
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {/* Record Expense Drawer */}
      <Drawer
        open={expDrawerOpen}
        title="تسجيل مصروف تشغيلي جديد"
        subtitle="يُسجّل مباشرة في حسابات الفرع ويؤثر على صافي الربح والرصيد"
        onClose={() => setExpDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitExpense();
          }}
          className="space-y-4 text-xs"
        >
          {!props.bootstrap.open_shift ? (
            <div className="rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 font-semibold text-[var(--tone-warning-ink)]">
              تنبيه: لا توجد وردية مفتوحة بالفرع. افتح وردية من شاشة الورديات أو الكاشير أولاً.
            </div>
          ) : null}

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              بند / فئة المصروف
            </label>
            <select
              value={expCategoryId}
              onChange={(e) => setExpCategoryId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              required
            >
              {props.bootstrap.expense_categories.map((ec) => (
                <option key={ec.id} value={ec.id}>
                  {ec.name} ({ec.account_name})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              المبلغ (ج.م)
            </label>
            <input
              type="number"
              min="1"
              step="0.01"
              value={expAmountEgp}
              onChange={(e) => setExpAmountEgp(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-bold text-[var(--ink-primary)] tabular-nums"
              required
            />
          </div>

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              الصرف من حساب (حد الدرج: {formatEgp(activeBranch?.drawer_expense_max_piasters ?? 50000)})
            </label>
            <select
              value={expPaidFrom}
              onChange={(e) =>
                setExpPaidFrom(
                  e.target.value as
                    | 'cash_drawer'
                    | 'main_safe'
                    | 'instapay'
                    | 'mobile_wallet'
                    | 'bank_card_pos',
                )
              }
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {(
                ['cash_drawer', 'main_safe', 'instapay', 'mobile_wallet', 'bank_card_pos'] as const
              ).map((r) => (
                <option key={r} value={r}>
                  {ACCOUNT_ROLE_AR[r]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              البيان / ملاحظات
            </label>
            <input
              type="text"
              value={expNotes}
              onChange={(e) => setExpNotes(e.target.value)}
              placeholder="مثال: فاتورة كهرباء / مستلزمات تغليف"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setExpDrawerOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={previewBusy || !props.bootstrap.open_shift || parseEgpToPiasters(expAmountEgp) <= 0}
              onClick={() =>
                void runLedgerPreview('accounting.expense.record', {
                  branch_id: activeBranchId,
                  shift_id: props.bootstrap.open_shift?.id,
                  category_id: expCategoryId || props.bootstrap.expense_categories[0]?.id,
                  amount_piasters: parseEgpToPiasters(expAmountEgp),
                  paid_from_account_role: expPaidFrom,
                  notes: expNotes.trim() || undefined,
                  entry_date: todayStr,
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
              disabled={expBusy || !props.bootstrap.open_shift}
              loading={expBusy}
            >
              {expBusy ? tx('جاري الحفظ...', 'Saving...') : tx('تسجيل المصروف', 'Record Expense')}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* New Expense Category Modal */}
      <Modal
        open={catModalOpen}
        title="إضافة فئة مصروف جديدة"
        onClose={() => setCatModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateExpCategory(e);
          }}
          className="space-y-3 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">اسم الفئة</label>
            <input
              type="text"
              value={newExpCatName}
              onChange={(e) => setNewExpCatName(e.target.value)}
              placeholder="مثال: تسويق وإعلانات ممولة"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              ربط بحساب المصروفات بالشجرة
            </label>
            <select
              value={newExpCatAccountId}
              onChange={(e) => setNewExpCatAccountId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.accounts
                .filter((a) => a.account_type === 'expense')
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setCatModalOpen(false)}>
              إلغاء
            </Button>
            <Button type="submit" variant="primary" size="sm">
              حفظ الفئة
            </Button>
          </div>
        </form>
      </Modal>

      <ManagerPinModal
        open={expPinOpen}
        title="موافقة المدير على مصروف من الدرج"
        description="المبلغ يتجاوز الحد المسموح للصرف المباشر من درج الكاشير؛ يلزم اعتماد + PIN المدير أو المالك."
        users={props.bootstrap.users}
        defaultReason={expNotes || 'اعتماد مصروف يتجاوز حد الدرج'}
        busy={expBusy}
        onCancel={() => setExpPinOpen(false)}
        onConfirm={submitExpense}
      />

      <LedgerPreviewModal
        open={previewOpen}
        preview={previewResult}
        onClose={() => setPreviewOpen(false)}
      />
    </div>
  );
}
