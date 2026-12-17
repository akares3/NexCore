import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Calendar,
  Download,
  Eye,
  FileSpreadsheet,
  FolderTree,
  KeyRound,
  Lock,
  Plus,
  Receipt,
  RefreshCw,
  Scale,
  Trash2,
  TrendingUp,
  Unlock,
  Wallet,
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
  cancelBackofficeExpenseApi,
  cancelSupplierBillApi,
  createBackofficeExpenseApi,
  createSupplierBillApi,
  fetchBackofficeExpensesApi,
  fetchDocumentContext,
  fetchFixedAssetsApi,
  fetchSupplierBillsApi,
  mapDocumentTimelineToEntries,
  previewLedgerActionApi,
  registerFixedAssetApi,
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
import { DOCSTATUS_LABELS, useI18n } from '../lib/i18n';
import type {
  AccountBalanceLine,
  AccountTreeNode,
  AccountingOverviewData,
  AuthUser,
  BackofficeExpenseRecord,
  BootstrapData,
  CostCenterRecord,
  DocumentContextResponse,
  FiscalYearRecord,
  FixedAssetRecord,
  NavRoute,
  PartyOpenDocumentDto,
  PaymentEntryRecordDto,
  PeriodClosingVoucherDto,
  SupplierBillRecord,
} from '../lib/types';

type AccountingTabId =
  | 'pnl'
  | 'expenses'
  | 'bills'
  | 'assets'
  | 'trial'
  | 'journals'
  | 'operations';

function normalizeAccountingTab(raw?: string): AccountingTabId {
  if (
    raw === 'expenses' ||
    raw === 'bills' ||
    raw === 'assets' ||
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
  const [transferFromAccountId, setTransferFromAccountId] = useState<string>('');
  const [transferToAccountId, setTransferToAccountId] = useState<string>('');
  const [transferAmountEgp, setTransferAmountEgp] = useState<string>('');
  const [transferDate, setTransferDate] = useState<string>(todayStr);
  const [transferDesc, setTransferDesc] = useState<string>('');
  const [transferBusy, setTransferBusy] = useState<boolean>(false);

  // Phase 14: Shift-Free Back-Office Expenses, Non-Stock Supplier Bills & Fixed Assets
  const [backofficeExpenses, setBackofficeExpenses] = useState<BackofficeExpenseRecord[]>([]);
  const [boExpAccountId, setBoExpAccountId] = useState<string>('acc_6010');
  const [boPaidFromAccountId, setBoPaidFromAccountId] = useState<string>('');
  const [boPayMethod, setBoPayMethod] = useState<string>('cash');
  const [boRefNo, setBoRefNo] = useState<string>('');

  const [supplierBills, setSupplierBills] = useState<SupplierBillRecord[]>([]);
  const [billModalOpen, setBillModalOpen] = useState<boolean>(false);
  const [billSupplierId, setBillSupplierId] = useState<string>(
    props.bootstrap.suppliers[0]?.id ?? '',
  );
  const [billInvNo, setBillInvNo] = useState<string>('');
  const [billDate, setBillDate] = useState<string>(todayStr);
  const [billLineKind, setBillLineKind] = useState<'service_expense' | 'fixed_asset'>('service_expense');
  const [billTargetAccountId, setBillTargetAccountId] = useState<string>('acc_6010');
  const [billLineDesc, setBillLineDesc] = useState<string>('');
  const [billQty, setBillQty] = useState<string>('1');
  const [billUnitPriceEgp, setBillUnitPriceEgp] = useState<string>('');
  const [billVatEgp, setBillVatEgp] = useState<string>('0');
  const [billAssetName, setBillAssetName] = useState<string>('');
  const [billNotes, setBillNotes] = useState<string>('');
  const [billBusy, setBillBusy] = useState<boolean>(false);

  const [fixedAssets, setFixedAssets] = useState<FixedAssetRecord[]>([]);
  const [assetModalOpen, setAssetModalOpen] = useState<boolean>(false);
  const [assetName, setAssetName] = useState<string>('');
  const [assetAccountId, setAssetAccountId] = useState<string>('acc_1510');
  const [assetPaidFromAccountId, setAssetPaidFromAccountId] = useState<string>('');
  const [assetCostEgp, setAssetCostEgp] = useState<string>('');
  const [assetDate, setAssetDate] = useState<string>(todayStr);
  const [assetNotes, setAssetNotes] = useState<string>('');
  const [assetBusy, setAssetBusy] = useState<boolean>(false);

  // Phase 10: Opening Balances (`accounting.openingBalance.set` — Owner + Owner PIN)
  const [openBalAccountId, setOpenBalAccountId] = useState<string>('acc_1020');
  const [openBalContraId, setOpenBalContraId] = useState<string>('acc_3010');
  const [openBalAmountEgp, setOpenBalAmountEgp] = useState<string>('');
  const [openBalDate, setOpenBalDate] = useState<string>(monthStartStr);
  const [openBalDesc, setOpenBalDesc] = useState<string>('');
  const [openBalPin, setOpenBalPin] = useState<string>('');
  const [openBalBusy, setOpenBalBusy] = useState<boolean>(false);

  // Phase 13: COA Tree & Create Account
  const [trialView, setTrialView] = useState<'table' | 'tree'>('table');
  const [coaTreeRoots, setCoaTreeRoots] = useState<AccountTreeNode[]>([]);
  const [coaTreeLoading, setCoaTreeLoading] = useState<boolean>(false);
  const [newAccModalOpen, setNewAccModalOpen] = useState<boolean>(false);
  const [newAccCode, setNewAccCode] = useState<string>('');
  const [newAccName, setNewAccName] = useState<string>('');
  const [newAccParentId, setNewAccParentId] = useState<string>('acc_grp_6000');
  const [newAccIsGroup, setNewAccIsGroup] = useState<boolean>(false);
  const [newAccBusy, setNewAccBusy] = useState<boolean>(false);

  // Phase 13: Cost Centers & P&L Cost Center Filter
  const [selectedCostCenterId, setSelectedCostCenterId] = useState<string>('');
  const [filteredPnl, setFilteredPnl] = useState<AccountingOverviewData['pnl'] | null>(null);
  const [pnlFilterLoading, setPnlFilterLoading] = useState<boolean>(false);
  const [ccModalOpen, setCcModalOpen] = useState<boolean>(false);
  const [ccCode, setCcCode] = useState<string>('');
  const [ccName, setCcName] = useState<string>('');
  const [ccIsDefault, setCcIsDefault] = useState<boolean>(false);
  const [ccBusy, setCcBusy] = useState<boolean>(false);

  // Phase 13: Expense Lifecycle (Submit / Cancel / Amend)
  const [expLifecycleBusyId, setExpLifecycleBusyId] = useState<string | null>(null);
  const [cancelledExpenseIds, setCancelledExpenseIds] = useState<string[]>([]);
  const [cancelReasonTarget, setCancelReasonTarget] = useState<
    | { kind: 'expense'; id: string; label: string }
    | { kind: 'payment'; id: string; label: string }
    | null
  >(null);
  const [cancelReasonInput, setCancelReasonInput] = useState<string>('');
  const [cancelReasonBusy, setCancelReasonBusy] = useState<boolean>(false);

  // Phase 13: AR/AP Payment Entries
  const [paymentEntries, setPaymentEntries] = useState<PaymentEntryRecordDto[]>([]);
  const [peLoading, setPeLoading] = useState<boolean>(false);
  const [peModalOpen, setPeModalOpen] = useState<boolean>(false);
  const [peType, setPeType] = useState<'pay' | 'receive'>('pay');
  const [pePartyId, setPePartyId] = useState<string>('');
  const [peAccountRole, setPeAccountRole] = useState<
    'main_safe' | 'cash_drawer' | 'instapay' | 'mobile_wallet' | 'bank_card_pos'
  >('main_safe');
  const [pePaidAccountId, setPePaidAccountId] = useState<string>('');
  const [peAmountEgp, setPeAmountEgp] = useState<string>('');
  const [peDate, setPeDate] = useState<string>(todayStr);
  const [peNotes, setPeNotes] = useState<string>('');
  const [peBusy, setPeBusy] = useState<boolean>(false);
  const [peCustomers, setPeCustomers] = useState<Array<{ id: string; name: string }>>([]);
  const [peOpenDocs, setPeOpenDocs] = useState<PartyOpenDocumentDto[]>([]);
  const [peAllocMap, setPeAllocMap] = useState<Record<string, string>>({});

  // Phase 13: Fiscal Years, Period Closing Voucher & Safe Reopen
  const [fiscalYears, setFiscalYears] = useState<FiscalYearRecord[]>(
    props.bootstrap.fiscal_years ?? [],
  );
  const [pcvList, setPcvList] = useState<PeriodClosingVoucherDto[]>([]);
  const [fyModalOpen, setFyModalOpen] = useState<boolean>(false);
  const [fyName, setFyName] = useState<string>('');
  const [fyStart, setFyStart] = useState<string>(`${todayStr.slice(0, 4)}-01-01`);
  const [fyEnd, setFyEnd] = useState<string>(`${todayStr.slice(0, 4)}-12-31`);
  const [fyShort, setFyShort] = useState<boolean>(false);
  const [fyBusy, setFyBusy] = useState<boolean>(false);

  const [pcvModalOpen, setPcvModalOpen] = useState<boolean>(false);
  const [pcvFiscalYearId, setPcvFiscalYearId] = useState<string>(
    props.bootstrap.fiscal_years?.[0]?.id ?? '',
  );
  const [pcvStart, setPcvStart] = useState<string>(monthStartStr);
  const [pcvEnd, setPcvEnd] = useState<string>(todayStr);
  const [pcvRemarks, setPcvRemarks] = useState<string>('');
  const [pcvBusy, setPcvBusy] = useState<boolean>(false);

  const [reopenModalOpen, setReopenModalOpen] = useState<boolean>(false);
  const [reopenPeriodId, setReopenPeriodId] = useState<string>('');
  const [reopenYear, setReopenYear] = useState<number>(
    Number.parseInt(toDate.slice(0, 4), 10) || new Date().getFullYear(),
  );
  const [reopenMonth, setReopenMonth] = useState<number>(
    Number.parseInt(toDate.slice(5, 7), 10) || new Date().getMonth() + 1,
  );
  const [reopenPin, setReopenPin] = useState<string>('');
  const [reopenReason, setReopenReason] = useState<string>('');
  const [reopenBusy, setReopenBusy] = useState<boolean>(false);

  // Station 3: Optional Cost Centers on Expenses/Payments/Journals + Journal Vouchers lifecycle
  const [expCostCenterId, setExpCostCenterId] = useState<string>('');
  const [peCostCenterId, setPeCostCenterId] = useState<string>('');
  const [jeCostCenterId, setJeCostCenterId] = useState<string>('');
  const [journalVouchers, setJournalVouchers] = useState<
    Array<{
      id: string;
      voucher_number: string;
      entry_date: string;
      description: string;
      docstatus: 0 | 1 | 2;
      amended_from: string | null;
      journal_entry_id: string | null;
      cost_center_id: string | null;
    }>
  >([]);
  const [jvLifecycleBusyId, setJvLifecycleBusyId] = useState<string | null>(null);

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
      const [res, boList, billList, faList] = await Promise.all([
        apiGet<{ ok: boolean; error?: string } & AccountingOverviewData>(
          `/api/accounting/overview?branch_id=${encodeURIComponent(activeBranchId)}&from_date=${encodeURIComponent(fromDate)}&to_date=${encodeURIComponent(toDate)}&year=${year}&month=${month}`,
        ),
        fetchBackofficeExpensesApi(activeBranchId).catch(() => []),
        fetchSupplierBillsApi(activeBranchId).catch(() => []),
        fetchFixedAssetsApi(activeBranchId).catch(() => []),
      ]);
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
        cash_and_custody_accounts: res.cash_and_custody_accounts,
        operational_day_cutoff_time: res.operational_day_cutoff_time,
      });
      setBackofficeExpenses(boList);
      setSupplierBills(billList);
      setFixedAssets(faList);
      const selectableCash = res.cash_and_custody_accounts ?? [];
      if (selectableCash.length > 0) {
        if (!props.bootstrap.open_shift) {
          setBoPaidFromAccountId((prev) => prev || selectableCash[0]!.id);
        }
        setPePaidAccountId((prev) => prev || selectableCash[0]!.id);
        setTransferFromAccountId((prev) => prev || selectableCash[0]!.id);
        setTransferToAccountId((prev) => prev || (selectableCash[1]?.id ?? selectableCash[0]!.id));
        setAssetPaidFromAccountId((prev) => prev || selectableCash[0]!.id);
      }
      const firstExp = res.balances.accounts.find(
        (a) => a.account_type === 'expense' || a.code.startsWith('6'),
      );
      if (firstExp) {
        setBoExpAccountId((prev) => prev || firstExp.account_id);
      }
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  const leafCostCenters = useMemo<CostCenterRecord[]>(
    () =>
      (props.bootstrap.cost_centers ?? []).filter(
        (cc) => cc.is_group === 0 && cc.is_active === 1 && (!cc.branch_id || cc.branch_id === activeBranchId),
      ),
    [props.bootstrap.cost_centers, activeBranchId],
  );

  const groupAccounts = useMemo(
    () => props.bootstrap.accounts.filter((a) => a.is_group === 1),
    [props.bootstrap.accounts],
  );

  const leafAccounts = useMemo(
    () => props.bootstrap.accounts.filter((a) => a.is_group !== 1),
    [props.bootstrap.accounts],
  );

  const loadCoaTree = async (): Promise<void> => {
    setCoaTreeLoading(true);
    try {
      const res = await callKernelAction<{ roots: AccountTreeNode[] }>({
        action: 'accounting.account.tree',
        payload: { branch_id: activeBranchId, as_of_date: toDate },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setCoaTreeRoots(res.roots ?? []);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCoaTreeLoading(false);
    }
  };

  const loadPhase13Operations = async (): Promise<void> => {
    setPeLoading(true);
    try {
      const [peRes, fyRes, pcvRes, jvRes] = await Promise.all([
        callKernelAction<{ payment_entries: PaymentEntryRecordDto[] }>({
          action: 'accounting.paymentEntry.list',
          payload: { branch_id: activeBranchId, limit: 25 },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        }),
        callKernelAction<{ fiscal_years: FiscalYearRecord[] }>({
          action: 'accounting.fiscalYear.list',
          payload: {},
          actorId: props.user.id,
          deviceId: activeDeviceId,
        }),
        callKernelAction<{ period_closing_vouchers: PeriodClosingVoucherDto[] }>({
          action: 'accounting.periodClosing.list',
          payload: { branch_id: activeBranchId },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        }),
        callKernelAction<{
          journal_vouchers: Array<{
            id: string;
            voucher_number: string;
            entry_date: string;
            description: string;
            docstatus: 0 | 1 | 2;
            amended_from: string | null;
            journal_entry_id: string | null;
            cost_center_id: string | null;
          }>;
        }>({
          action: 'accounting.journalVoucher.list',
          payload: { branch_id: activeBranchId, limit: 25 },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        }),
      ]);
      setPaymentEntries(peRes.payment_entries ?? []);
      setFiscalYears(fyRes.fiscal_years ?? []);
      setJournalVouchers(jvRes.journal_vouchers ?? []);
      if (!pcvFiscalYearId && (fyRes.fiscal_years?.length ?? 0) > 0) {
        setPcvFiscalYearId(fyRes.fiscal_years[0]?.id ?? '');
      }
      setPcvList(pcvRes.period_closing_vouchers ?? []);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPeLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, [activeBranchId, fromDate, toDate]);

  useEffect(() => {
    if (tab === 'trial' && trialView === 'tree') {
      void loadCoaTree();
    }
  }, [tab, trialView, activeBranchId, toDate]);

  useEffect(() => {
    if (tab === 'operations') {
      void loadPhase13Operations();
    }
  }, [tab, activeBranchId]);

  useEffect(() => {
    if (!selectedCostCenterId) {
      setFilteredPnl(null);
      return;
    }
    let cancelled = false;
    setPnlFilterLoading(true);
    void (async () => {
      try {
        const res = await callKernelAction<AccountingOverviewData['pnl']>({
          action: 'accounting.reports.pnl',
          payload: {
            branch_id: activeBranchId,
            from_date: fromDate,
            to_date: toDate,
            cost_center_id: selectedCostCenterId,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        if (!cancelled) setFilteredPnl(res);
      } catch (err: unknown) {
        if (!cancelled) {
          setFilteredPnl(null);
          props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
        }
      } finally {
        if (!cancelled) setPnlFilterLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedCostCenterId, activeBranchId, fromDate, toDate]);

  useEffect(() => {
    if (!peModalOpen) return;
    if (peType === 'receive' && peCustomers.length === 0) {
      void callKernelAction<{ customers?: Array<{ id: string; name: string }> }>({
        action: 'crm.customer.list',
        payload: { limit: 200 },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      })
        .then((res) => {
          const list = res.customers ?? [];
          setPeCustomers(list);
          if (!pePartyId && list[0]) setPePartyId(list[0].id);
        })
        .catch(() => {});
    } else if (peType === 'pay' && !pePartyId && props.bootstrap.suppliers[0]) {
      setPePartyId(props.bootstrap.suppliers[0].id);
    }
  }, [peModalOpen, peType]);

  useEffect(() => {
    if (!peModalOpen || !pePartyId) {
      setPeOpenDocs([]);
      setPeAllocMap({});
      return;
    }
    let cancelled = false;
    const partyType = peType === 'pay' ? 'supplier' : 'customer';
    void callKernelAction<{ open_invoices: PartyOpenDocumentDto[] }>({
      action: 'accounting.party.statement',
      payload: {
        branch_id: activeBranchId,
        party_type: partyType,
        party_id: pePartyId,
      },
      actorId: props.user.id,
      deviceId: activeDeviceId,
    })
      .then((res) => {
        if (!cancelled) {
          setPeOpenDocs(res.open_invoices ?? []);
          setPeAllocMap({});
        }
      })
      .catch(() => {
        if (!cancelled) setPeOpenDocs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [peModalOpen, peType, pePartyId, activeBranchId]);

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

  const submitExpense = async (
    approval?: ManagerPinApproval,
    saveAsDraft = false,
  ): Promise<void> => {
    const amtPiasters = parseEgpToPiasters(expAmountEgp);
    if (amtPiasters <= 0) return;

    const openShift = props.bootstrap.open_shift;
    // Shift-free Back-Office Expense when no POS shift is open OR when paying from a chosen COA safe/bank/custody account
    if (!openShift || boPaidFromAccountId) {
      setExpBusy(true);
      try {
        const chosenCat = props.bootstrap.expense_categories.find((c) => c.id === expCategoryId);
        const resolvedExpAccountId = boExpAccountId || chosenCat?.account_id || 'acc_6010';
        const resolvedPaidAccountId =
          boPaidFromAccountId ||
          overview?.cash_and_custody_accounts?.[0]?.id ||
          'acc_1020';
        await createBackofficeExpenseApi({
          branch_id: activeBranchId,
          expense_date: todayStr,
          expense_account_id: resolvedExpAccountId,
          paid_from_account_id: resolvedPaidAccountId,
          cost_center_id: expCostCenterId || undefined,
          amount_piasters: amtPiasters,
          payment_method: boPayMethod,
          ref_no: boRefNo.trim() || undefined,
          category_label: chosenCat?.name,
          notes: expNotes.trim() || undefined,
          save_as_draft: saveAsDraft,
        });
        setExpDrawerOpen(false);
        setExpAmountEgp('');
        setExpNotes('');
        setBoRefNo('');
        props.notify(
          'success',
          saveAsDraft
            ? tx('تم حفظ المصروف كمسودة.', 'Back-office expense saved as draft.')
            : tx('تم تسجيل المصروف الإداري وترحيله.', 'Back-office expense posted.'),
        );
        await Promise.all([loadOverview(), props.onRefresh()]);
      } catch (err: unknown) {
        props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
      } finally {
        setExpBusy(false);
      }
      return;
    }

    const drawerCap = activeBranch?.drawer_expense_max_piasters ?? 50000;
    if (!saveAsDraft && expPaidFrom === 'cash_drawer' && amtPiasters > drawerCap && !approval) {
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
          cost_center_id: expCostCenterId || undefined,
          approved_by_user_id: approval?.approverUserId,
          notes: expNotes.trim() || undefined,
          entry_date: todayStr,
          save_as_draft: saveAsDraft,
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
      props.notify(
        'success',
        saveAsDraft
          ? tx('تم حفظ المصروف كمسودة.', 'Expense saved as draft.')
          : tx('تم تسجيل المصروف وترحيل القيد المحاسبي بنجاح.', 'Expense recorded and posted.'),
      );
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setExpBusy(false);
    }
  };

  const handleSubmitDraftExpense = async (expenseId: string): Promise<void> => {
    setExpLifecycleBusyId(expenseId);
    try {
      await callKernelAction({
        action: 'accounting.expense.submit',
        payload: { expense_id: expenseId, entry_date: todayStr },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم اعتماد المصروف وترحيل القيد.', 'Expense submitted and posted.'));
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setExpLifecycleBusyId(null);
    }
  };

  const handleAmendExpense = async (expenseId: string): Promise<void> => {
    setExpLifecycleBusyId(expenseId);
    try {
      await callKernelAction({
        action: 'accounting.expense.amend',
        payload: { expense_id: expenseId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم إنشاء مسودة معدلة للمصروف.', 'Amended expense draft created.'));
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setExpLifecycleBusyId(null);
    }
  };

  const handleConfirmCancelDocument = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!cancelReasonTarget || !cancelReasonInput.trim()) return;
    setCancelReasonBusy(true);
    try {
      if (cancelReasonTarget.kind === 'expense') {
        await callKernelAction({
          action: 'accounting.expense.cancel',
          payload: {
            expense_id: cancelReasonTarget.id,
            cancel_reason: cancelReasonInput.trim(),
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        setCancelledExpenseIds((prev) =>
          prev.includes(cancelReasonTarget.id) ? prev : [...prev, cancelReasonTarget.id],
        );
        props.notify('success', tx('تم إلغاء المصروف وعكس القيد.', 'Expense cancelled with GL reversal.'));
        await Promise.all([loadOverview(), props.onRefresh()]);
      } else {
        await callKernelAction({
          action: 'accounting.paymentEntry.cancel',
          payload: {
            payment_entry_id: cancelReasonTarget.id,
            cancel_reason: cancelReasonInput.trim(),
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        props.notify('success', tx('تم إلغاء سند الدفع وعكس القيد.', 'Payment entry cancelled.'));
        await Promise.all([loadOverview(), loadPhase13Operations(), props.onRefresh()]);
      }
      setCancelReasonTarget(null);
      setCancelReasonInput('');
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCancelReasonBusy(false);
    }
  };

  const handleCreateAccount = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!newAccCode.trim() || !newAccName.trim() || !newAccParentId) return;
    setNewAccBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.account.create',
        payload: {
          code: newAccCode.trim(),
          name: newAccName.trim(),
          parent_account_id: newAccParentId,
          is_group: newAccIsGroup ? 1 : 0,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setNewAccModalOpen(false);
      setNewAccCode('');
      setNewAccName('');
      setNewAccIsGroup(false);
      props.notify('success', tx('تم إضافة الحساب للشجرة بنجاح.', 'Account added to Chart of Accounts.'));
      await Promise.all([loadOverview(), loadCoaTree(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setNewAccBusy(false);
    }
  };

  const handleCreateCostCenter = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ccCode.trim() || !ccName.trim()) return;
    setCcBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.costCenter.create',
        payload: {
          code: ccCode.trim(),
          name: ccName.trim(),
          branch_id: activeBranchId,
          is_group: 0,
          is_default: ccIsDefault ? 1 : 0,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setCcModalOpen(false);
      setCcCode('');
      setCcName('');
      setCcIsDefault(false);
      props.notify('success', tx('تم إنشاء مركز التكلفة بنجاح.', 'Cost center created.'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCcBusy(false);
    }
  };

  const handleCreatePaymentEntry = async (saveAsDraft: boolean): Promise<void> => {
    const paidPiasters = parseEgpToPiasters(peAmountEgp);
    if (!pePartyId || paidPiasters <= 0) return;
    setPeBusy(true);
    try {
      const partyType = peType === 'pay' ? 'supplier' : 'customer';
      const defaultRefType = partyType === 'supplier' ? 'purchase_invoice' : 'sales_order';
      const references = peOpenDocs
        .filter((doc) => doc.document_type !== 'supplier_bill')
        .map((doc) => ({
          reference_type: doc.document_type || defaultRefType,
          reference_id: doc.document_id,
          allocated_piasters: parseEgpToPiasters(peAllocMap[doc.document_id] ?? ''),
        }))
        .filter((r) => r.allocated_piasters > 0);
      const billAllocations = peOpenDocs
        .filter((doc) => doc.document_type === 'supplier_bill')
        .map((doc) => ({
          supplier_bill_id: doc.document_id,
          allocated_piasters: parseEgpToPiasters(peAllocMap[doc.document_id] ?? ''),
        }))
        .filter((r) => r.allocated_piasters > 0);

      await callKernelAction({
        action: 'accounting.paymentEntry.create',
        payload: {
          branch_id: activeBranchId,
          payment_type: peType,
          party_type: partyType,
          party_id: pePartyId,
          payment_account_role: peAccountRole,
          ...(pePaidAccountId ? { paid_account_id: pePaidAccountId } : {}),
          paid_amount_piasters: paidPiasters,
          posting_date: peDate || todayStr,
          cost_center_id: peCostCenterId || undefined,
          notes: peNotes.trim() || undefined,
          save_as_draft: saveAsDraft,
          references,
          ...(billAllocations.length > 0 ? { bill_allocations: billAllocations } : {}),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setPeModalOpen(false);
      setPeAmountEgp('');
      setPeNotes('');
      setPeAllocMap({});
      props.notify(
        'success',
        saveAsDraft
          ? tx('تم حفظ السند كمسودة.', 'Payment entry saved as draft.')
          : tx('تم اعتماد سند الدفع وترحيل القيد.', 'Payment entry submitted.'),
      );
      await Promise.all([loadOverview(), loadPhase13Operations(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPeBusy(false);
    }
  };

  const handleSubmitPaymentEntry = async (paymentEntryId: string): Promise<void> => {
    setPeBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.paymentEntry.submit',
        payload: { payment_entry_id: paymentEntryId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم اعتماد السند بنجاح.', 'Payment entry submitted.'));
      await Promise.all([loadOverview(), loadPhase13Operations(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPeBusy(false);
    }
  };

  const handleAmendPaymentEntry = async (paymentEntryId: string): Promise<void> => {
    setPeBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.paymentEntry.amend',
        payload: { payment_entry_id: paymentEntryId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم إنشاء مسودة معدلة للسند.', 'Amended payment draft created.'));
      await loadPhase13Operations();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPeBusy(false);
    }
  };

  const handleCreateFiscalYear = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!fyName.trim() || !fyStart || !fyEnd) return;
    setFyBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.fiscalYear.create',
        payload: {
          name: fyName.trim(),
          year_start_date: fyStart,
          year_end_date: fyEnd,
          is_short_year: fyShort ? 1 : 0,
          is_default: 0,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setFyModalOpen(false);
      setFyName('');
      setFyShort(false);
      props.notify('success', tx('تم إنشاء السنة المالية بنجاح.', 'Fiscal year created.'));
      await Promise.all([loadPhase13Operations(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setFyBusy(false);
    }
  };

  const handleSubmitPeriodClosing = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!pcvFiscalYearId || !pcvStart || !pcvEnd) return;
    setPcvBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.periodClosing.create',
        payload: {
          branch_id: activeBranchId,
          fiscal_year_id: pcvFiscalYearId,
          period_start_date: pcvStart,
          period_end_date: pcvEnd,
          remarks: pcvRemarks.trim() || undefined,
          save_as_draft: false,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setPcvModalOpen(false);
      setPcvRemarks('');
      props.notify('success', tx('تم إقفال الفترة وترحيل الأرباح لحساب 3030.', 'Period closing voucher submitted to 3030.'));
      await Promise.all([loadOverview(), loadPhase13Operations(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPcvBusy(false);
    }
  };

  const handleReopenPeriod = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!reopenPin.trim() || !reopenReason.trim()) return;
    setReopenBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.period.reopen',
        payload: {
          ...(reopenPeriodId
            ? { period_id: reopenPeriodId }
            : { branch_id: activeBranchId, year: reopenYear, month: reopenMonth }),
          owner_pin: reopenPin.trim(),
          reason: reopenReason.trim(),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setReopenModalOpen(false);
      setReopenPin('');
      setReopenReason('');
      setReopenPeriodId('');
      props.notify('success', tx('تم إعادة فتح الفترة المحاسبية وعكس قيد الإقفال.', 'Accounting period reopened safely.'));
      await Promise.all([loadOverview(), loadPhase13Operations(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setReopenBusy(false);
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

  const buildManualJournalPayload = (saveAsDraft = false): Record<string, unknown> => ({
    branch_id: activeBranchId,
    entry_date: jeDate || todayStr,
    description: jeDescription.trim() || tx('قيد يومي يدوي', 'Manual Journal Entry'),
    cost_center_id: jeCostCenterId || undefined,
    save_as_draft: saveAsDraft,
    lines: jeLines.map((line) => ({
      account_id: line.account_id,
      debit_piasters: parseEgpToPiasters(line.debit_egp),
      credit_piasters: parseEgpToPiasters(line.credit_egp),
      cost_center_id: jeCostCenterId || undefined,
      memo: line.memo.trim() || null,
    })),
  });

  const handlePostManualJournal = async (e?: FormEvent, saveAsDraft = false): Promise<void> => {
    e?.preventDefault();
    if (!canPostJournals) {
      props.notify('error', tx('الصلاحية للمالك أو المحاسب فقط.', 'Owner or accountant only.'));
      return;
    }
    setJeBusy(true);
    try {
      await callKernelAction({
        action: 'accounting.journalVoucher.create',
        payload: buildManualJournalPayload(saveAsDraft),
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setJeDescription('');
      setJeLines([
        { account_id: 'acc_1020', debit_egp: '', credit_egp: '', memo: '' },
        { account_id: 'acc_3010', debit_egp: '', credit_egp: '', memo: '' },
      ]);
      props.notify(
        'success',
        saveAsDraft
          ? tx('تم حفظ سند القيد كمسودة.', 'Journal voucher saved as draft.')
          : tx('تم اعتماد وترحيل سند القيد بنجاح.', 'Journal voucher submitted and posted.'),
      );
      await Promise.all([loadOverview(), loadPhase13Operations(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setJeBusy(false);
    }
  };

  const handleJournalVoucherAction = async (
    voucherId: string,
    op: 'submit' | 'cancel' | 'amend',
  ): Promise<void> => {
    setJvLifecycleBusyId(voucherId);
    try {
      if (op === 'submit') {
        await callKernelAction({
          action: 'accounting.journalVoucher.submit',
          payload: { journal_voucher_id: voucherId },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        props.notify('success', tx('تم اعتماد القيد وترحيله للدفتر.', 'Journal voucher submitted.'));
      } else if (op === 'cancel') {
        await callKernelAction({
          action: 'accounting.journalVoucher.cancel',
          payload: { journal_voucher_id: voucherId, reason: 'إلغاء سند قيد يدوي' },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        props.notify('success', tx('تم إلغاء سند القيد بقيد عكسي.', 'Journal voucher cancelled with reversal.'));
      } else {
        await callKernelAction({
          action: 'accounting.journalVoucher.amend',
          payload: { journal_voucher_id: voucherId },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        props.notify('success', tx('تم إنشاء مسودة معدّلة من سند القيد.', 'Amended draft voucher created.'));
      }
      await Promise.all([loadOverview(), loadPhase13Operations(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setJvLifecycleBusyId(null);
    }
  };

  const buildSafeTransferPayload = (): Record<string, unknown> => ({
    branch_id: activeBranchId,
    from_account_role: transferFromRole,
    to_account_role: transferToRole,
    ...(transferFromAccountId ? { from_account_id: transferFromAccountId } : {}),
    ...(transferToAccountId ? { to_account_id: transferToAccountId } : {}),
    amount_piasters: parseEgpToPiasters(transferAmountEgp),
    entry_date: transferDate || todayStr,
    description: transferDesc.trim() || undefined,
  });

  const handleCreateSupplierBill = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const unitP = parseEgpToPiasters(billUnitPriceEgp);
    const vatP = parseEgpToPiasters(billVatEgp || '0');
    const qty = Number(billQty) || 1;
    if (!billSupplierId || !billTargetAccountId || !billLineDesc.trim() || unitP <= 0) {
      props.notify('error', tx('استكمل بيانات الفاتورة والمورد والمبلغ', 'Complete supplier bill details'));
      return;
    }
    setBillBusy(true);
    try {
      await createSupplierBillApi({
        branch_id: activeBranchId,
        supplier_id: billSupplierId,
        supplier_invoice_no: billInvNo.trim() || undefined,
        bill_date: billDate,
        notes: billNotes.trim() || undefined,
        save_as_draft: false,
        lines: [
          {
            line_kind: billLineKind,
            target_account_id: billTargetAccountId,
            description: billLineDesc.trim(),
            quantity: qty,
            unit_price_piasters: unitP,
            line_vat_piasters: vatP,
            asset_name: billLineKind === 'fixed_asset' ? billAssetName.trim() || billLineDesc.trim() : undefined,
          },
        ],
      });
      setBillModalOpen(false);
      setBillInvNo('');
      setBillLineDesc('');
      setBillUnitPriceEgp('');
      setBillVatEgp('0');
      setBillAssetName('');
      setBillNotes('');
      props.notify('success', tx('تم تسجيل وترحيل فاتورة المورد', 'Supplier bill posted'));
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setBillBusy(false);
    }
  };

  const handleRegisterAsset = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const costP = parseEgpToPiasters(assetCostEgp);
    if (!assetName.trim() || !assetAccountId || costP <= 0) {
      props.notify('error', tx('أدخل اسم الأصل وتكلفته', 'Enter fixed asset name and cost'));
      return;
    }
    setAssetBusy(true);
    try {
      await registerFixedAssetApi({
        branch_id: activeBranchId,
        name: assetName.trim(),
        asset_account_id: assetAccountId,
        acquisition_date: assetDate,
        acquisition_cost_piasters: costP,
        source_type: 'manual',
        paid_from_account_id: assetPaidFromAccountId || undefined,
        notes: assetNotes.trim() || undefined,
      });
      setAssetModalOpen(false);
      setAssetName('');
      setAssetCostEgp('');
      setAssetNotes('');
      props.notify('success', tx('تم تسجيل الأصل الثابت بالميزانية', 'Fixed asset registered'));
      await Promise.all([loadOverview(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setAssetBusy(false);
    }
  };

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

  const activePnl = filteredPnl ?? overview?.pnl;
  const operatingExpensesOnly = Math.max(
    0,
    (activePnl?.total_expense_piasters ?? 0) - (activePnl?.cogs_piasters ?? 0),
  );

  const reversedExpenseIdSet = useMemo(() => {
    const ids = new Set<string>(cancelledExpenseIds);
    for (const je of overview?.journal_entries ?? []) {
      if (je.reference_type === 'expense_reversal' && je.reference_id) {
        ids.add(je.reference_id);
      }
    }
    return ids;
  }, [overview?.journal_entries, cancelledExpenseIds]);

  const flattenedCoaRows = useMemo(() => {
    const out: Array<{ node: AccountTreeNode; depth: number }> = [];
    const q = search.trim().toLowerCase();
    const walk = (nodes: readonly AccountTreeNode[], depth: number): void => {
      for (const node of nodes) {
        const matchesSearch =
          !q || node.name.toLowerCase().includes(q) || node.code.toLowerCase().includes(q);
        const matchesNonZero =
          !nonZeroOnly || node.debit_piasters !== 0 || node.credit_piasters !== 0;
        if ((matchesSearch && matchesNonZero) || (q && node.children.length > 0)) {
          out.push({ node, depth });
        }
        if (node.children.length > 0) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(coaTreeRoots, 0);
    return out;
  }, [coaTreeRoots, search, nonZeroOnly]);

  const partyNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of props.bootstrap.suppliers) {
      map.set(`supplier:${s.id}`, s.name);
    }
    for (const c of peCustomers) {
      map.set(`customer:${c.id}`, c.name);
    }
    return map;
  }, [props.bootstrap.suppliers, peCustomers]);

  type ExpenseRow = AccountingOverviewData['expenses'][number];
  const resolveExpenseDocstatus = (exp: ExpenseRow): 0 | 1 | 2 => {
    if (
      exp.docstatus === 2 ||
      Boolean(exp.reversal_journal_entry_id) ||
      reversedExpenseIdSet.has(exp.id)
    ) {
      return 2;
    }
    if (exp.docstatus === 0 || !exp.journal_entry_id) {
      return 0;
    }
    return 1;
  };

  const expenseColumns: DataTableColumn<ExpenseRow>[] = [
    {
      key: 'created_at',
      header: tx('التاريخ', 'Date'),
      sortable: true,
      sortValue: (e) => e.created_at,
      render: (exp) => (
        <span className="text-[var(--ink-secondary)]">{formatDateShort(exp.created_at)}</span>
      ),
    },
    {
      key: 'category_name',
      header: tx('الفئة', 'Category'),
      sortable: true,
      sortValue: (e) => e.category_name,
      render: (exp) => <span className="font-bold text-[var(--ink-primary)]">{exp.category_name}</span>,
    },
    {
      key: 'amount_piasters',
      header: tx('المبلغ', 'Amount'),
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
      header: tx('سُدّد من', 'Paid From'),
      render: (exp) => (
        <span className="text-[var(--ink-secondary)]">
          {ACCOUNT_ROLE_AR[exp.paid_from_account_role] ?? exp.paid_from_account_role}
        </span>
      ),
    },
    {
      key: 'notes',
      header: tx('الملاحظات', 'Notes'),
      render: (exp) => <span className="text-[var(--ink-secondary)]">{exp.notes ?? '—'}</span>,
    },
    {
      key: 'status',
      header: tx('الحالة', 'Status'),
      render: (exp) => {
        const ds = resolveExpenseDocstatus(exp);
        const label = DOCSTATUS_LABELS[ds];
        return (
          <Badge tone={ds === 1 ? 'success' : ds === 2 ? 'danger' : 'warning'}>
            {tx(label.ar, label.en)}
          </Badge>
        );
      },
    },
    {
      key: 'actions',
      header: t('actions'),
      render: (exp) => {
        const ds = resolveExpenseDocstatus(exp);
        const busy = expLifecycleBusyId === exp.id;
        return (
          <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            {ds === 0 ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={busy}
                loading={busy}
                onClick={() => void handleSubmitDraftExpense(exp.id)}
              >
                {tx('اعتماد', 'Submit')}
              </Button>
            ) : null}
            {ds === 1 ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setCancelReasonInput('');
                  setCancelReasonTarget({
                    kind: 'expense',
                    id: exp.id,
                    label: `${exp.category_name} (${formatEgp(exp.amount_piasters)})`,
                  });
                }}
              >
                {tx('إلغاء', 'Cancel')}
              </Button>
            ) : null}
            {ds === 2 ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                loading={busy}
                onClick={() => void handleAmendExpense(exp.id)}
              >
                {tx('تعديل', 'Amend')}
              </Button>
            ) : null}
          </div>
        );
      },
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
                `المصروفات (${(overview?.expenses.length ?? 0) + backofficeExpenses.length})`,
                `Expenses (${(overview?.expenses.length ?? 0) + backofficeExpenses.length})`,
              ),
            },
            {
              id: 'bills',
              label: tx(
                `${t('accountingTabBills')} (${supplierBills.length})`,
                `${t('accountingTabBills')} (${supplierBills.length})`,
              ),
            },
            {
              id: 'assets',
              label: tx(
                `${t('accountingTabAssets')} (${fixedAssets.length})`,
                `${t('accountingTabAssets')} (${fixedAssets.length})`,
              ),
            },
            {
              id: 'trial',
              label: tx(
                `ميزان المراجعة (${overview?.balances.accounts.length ?? leafAccounts.length} حساب)`,
                `Trial Balance (${overview?.balances.accounts.length ?? leafAccounts.length})`,
              ),
            },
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
          {leafCostCenters.length > 0 ? (
            <Card className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[var(--ink-secondary)]">
                  {tx('مركز التكلفة:', 'Cost Center:')}
                </span>
                <select
                  aria-label={tx('فلتر مركز التكلفة', 'Cost Center Filter')}
                  value={selectedCostCenterId}
                  onChange={(e) => setSelectedCostCenterId(e.target.value)}
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold text-[var(--ink-primary)]"
                >
                  <option value="">{tx('كل مراكز التكلفة', 'All Cost Centers')}</option>
                  {leafCostCenters.map((cc) => (
                    <option key={cc.id} value={cc.id}>
                      {cc.code} — {cc.name}
                    </option>
                  ))}
                </select>
                {pnlFilterLoading ? (
                  <Badge tone="info">{tx('جاري التحديث...', 'Loading...')}</Badge>
                ) : selectedCostCenterId ? (
                  <Badge tone="info">{tx('مفلتر بمركز تكلفة', 'Cost Center Filtered')}</Badge>
                ) : null}
              </div>
              {selectedCostCenterId ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSelectedCostCenterId('')}
                >
                  {tx('عرض الكل', 'Show All')}
                </Button>
              ) : null}
            </Card>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label={tx('صافي الإيرادات', 'Net Revenue')}
              value={formatEgp(activePnl?.total_revenue_piasters ?? 0)}
              icon={<TrendingUp className="h-5 w-5" />}
              tone="info"
            />
            <StatCard
              label={tx('تكلفة البضاعة المباعة (COGS)', 'Cost of Goods Sold')}
              value={formatEgp(activePnl?.cogs_piasters ?? 0)}
              icon={<Scale className="h-5 w-5" />}
              tone="neutral"
            />
            <StatCard
              label={tx('المصروفات التشغيلية والخصومات', 'Operating Expenses')}
              value={formatEgp(operatingExpensesOnly)}
              icon={<Receipt className="h-5 w-5" />}
              tone="warning"
            />
            <StatCard
              label={tx('صافي الربح', 'Net Profit')}
              value={formatEgp(activePnl?.net_profit_piasters ?? 0)}
              icon={<BookOpen className="h-5 w-5" />}
              tone={(activePnl?.net_profit_piasters ?? 0) >= 0 ? 'success' : 'danger'}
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
                    label: tx('صافي الإيرادات', 'Net Revenue'),
                    value: Math.max(0, activePnl?.total_revenue_piasters ?? 0),
                    formattedValue: formatEgp(activePnl?.total_revenue_piasters ?? 0),
                    colorClass: 'bg-[var(--ink-primary)]',
                  },
                  {
                    label: tx('تكلفة البضاعة المباعة', 'COGS'),
                    value: Math.max(0, activePnl?.cogs_piasters ?? 0),
                    formattedValue: formatEgp(activePnl?.cogs_piasters ?? 0),
                    colorClass: 'bg-[var(--tone-warning-ink)]',
                  },
                  {
                    label: tx('المصروفات التشغيلية', 'Operating Expenses'),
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
            emptyTitle="لا توجد مصروفات نقطية مسجلة في هذا الفرع حتى الآن"
            emptyDescription="سجّل مصروفاً إدارياً أو تشغيلياً ليتم ترحيله تلقائياً لدفتر الأستاذ."
          />

          <div className="pt-2">
            <h4 className="mb-2 text-xs font-bold text-[var(--ink-primary)]">
              {tx('المصروفات الإدارية والعهد (بدون وردية كاشير)', 'Back-Office Expenses (Shift-Free)')} ({backofficeExpenses.length})
            </h4>
            <DataTable
              columns={[
                { key: 'num', header: tx('القسيمة', 'Voucher'), render: (r) => <span className="font-mono text-xs">{r.voucher_number}</span> },
                { key: 'date', header: tx('التاريخ', 'Date'), render: (r) => <span>{r.expense_date}</span> },
                { key: 'acc', header: tx('حساب المصروف', 'Expense Account'), render: (r) => <span>{r.expense_account_code} — {r.expense_account_name}</span> },
                { key: 'paid', header: tx('من حساب', 'Paid From'), render: (r) => <span>{r.paid_from_account_code} — {r.paid_from_account_name}</span> },
                { key: 'amt', header: tx('المبلغ', 'Amount'), align: 'end', numeric: true, render: (r) => <strong>{formatEgp(r.amount_piasters)}</strong> },
                {
                  key: 'st',
                  header: tx('الحالة', 'Status'),
                  align: 'end',
                  render: (r) =>
                    r.docstatus === 1 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          void cancelBackofficeExpenseApi(r.backoffice_expense_id, 'إلغاء من الشاشة')
                            .then(() => loadOverview())
                            .catch((err: unknown) => {
                              props.notify(
                                'error',
                                translateErrorAr(err instanceof Error ? err.message : String(err)),
                              );
                            });
                        }}
                      >
                        {tx('عكس', 'Reverse')}
                      </Button>
                    ) : (
                      <Badge tone={r.docstatus === 2 ? 'danger' : 'warning'}>
                        {r.docstatus === 2 ? tx('ملغى', 'Cancelled') : tx('مسودة', 'Draft')}
                      </Badge>
                    ),
                },
              ]}
              rows={backofficeExpenses}
              getRowKey={(r) => r.backoffice_expense_id}
              emptyTitle={tx('لا توجد مصروفات إدارية مسجلة بعد', 'No back-office expenses yet')}
            />
          </div>
        </div>
      ) : null}

      {tab === 'bills' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {tx('فواتير الموردين (الخدمات والمقاولات والأصول)', 'Non-Stock Supplier Bills')}
            </h3>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                if (!billSupplierId && props.bootstrap.suppliers[0]) {
                  setBillSupplierId(props.bootstrap.suppliers[0].id);
                }
                setBillModalOpen(true);
              }}
              icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              {tx('فاتورة مورد', 'New Supplier Bill')}
            </Button>
          </div>
          <DataTable
            columns={[
              { key: 'num', header: tx('رقم الفاتورة', 'Bill #'), render: (b) => <span className="font-mono text-xs">{b.bill_number}</span> },
              { key: 'sup', header: tx('المورد', 'Supplier'), render: (b) => <span className="font-semibold">{b.supplier_name}</span> },
              { key: 'dt', header: tx('التاريخ', 'Date'), render: (b) => <span>{b.bill_date}</span> },
              { key: 'tot', header: tx('الإجمالي', 'Total'), align: 'end', numeric: true, render: (b) => <strong>{formatEgp(b.total_piasters)}</strong> },
              { key: 'rem', header: tx('المتبقي', 'Remaining'), align: 'end', numeric: true, render: (b) => <span>{formatEgp(b.remaining_piasters)}</span> },
              {
                key: 'st',
                header: tx('الحالة', 'Status'),
                render: (b) => (
                  <Badge tone={b.status === 'paid' ? 'success' : b.status === 'cancelled' ? 'danger' : 'warning'}>
                    {b.status}
                  </Badge>
                ),
              },
              {
                key: 'act',
                header: tx('إجراء', 'Action'),
                align: 'end',
                render: (b) =>
                  b.docstatus === 1 && b.paid_amount_piasters === 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        void cancelSupplierBillApi(b.supplier_bill_id, 'إلغاء فاتورة مورد')
                          .then(() => loadOverview())
                          .catch((err: unknown) => {
                            props.notify(
                              'error',
                              translateErrorAr(err instanceof Error ? err.message : String(err)),
                            );
                          });
                      }}
                    >
                      {tx('عكس', 'Reverse')}
                    </Button>
                  ) : null,
              },
            ]}
            rows={supplierBills}
            getRowKey={(b) => b.supplier_bill_id}
            emptyTitle={tx('لا توجد فواتير خدمات أو أصول مسجلة', 'No supplier bills yet')}
          />
        </div>
      ) : null}

      {tab === 'assets' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {tx('سجل الأصول الثابتة (الميزانية العمومية)', 'Fixed Assets Register')}
            </h3>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setAssetModalOpen(true)}
              icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              {tx('تسجيل أصل', 'Add Asset')}
            </Button>
          </div>
          <DataTable
            columns={[
              { key: 'code', header: tx('الكود', 'Code'), render: (a) => <span className="font-mono text-xs">{a.asset_code}</span> },
              { key: 'name', header: tx('اسم الأصل', 'Asset'), render: (a) => <span className="font-semibold">{a.name}</span> },
              { key: 'acc', header: tx('الحساب', 'Account'), render: (a) => <span>{a.asset_account_code} — {a.asset_account_name}</span> },
              { key: 'dt', header: tx('تاريخ الاستحواذ', 'Date'), render: (a) => <span>{a.acquisition_date}</span> },
              { key: 'cost', header: tx('التكلفة', 'Cost'), align: 'end', numeric: true, render: (a) => <strong>{formatEgp(a.acquisition_cost_piasters)}</strong> },
              { key: 'st', header: tx('الحالة', 'Status'), render: (a) => <Badge tone={a.status === 'active' ? 'success' : 'neutral'}>{a.status}</Badge> },
            ]}
            rows={fixedAssets}
            getRowKey={(a) => a.fixed_asset_id}
            emptyTitle={tx('لا توجد أصول ثابتة مسجلة بعد', 'No fixed assets yet')}
          />
        </div>
      ) : null}

      {tab === 'trial' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant={trialView === 'table' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setTrialView('table')}
              >
                {tx('ميزان المراجعة', 'Trial Balance')}
              </Button>
              <Button
                type="button"
                variant={trialView === 'tree' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setTrialView('tree')}
                icon={<FolderTree className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('شجرة الحسابات', 'COA Tree')}
              </Button>
            </div>
            {canPostJournals ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  setNewAccParentId(groupAccounts[0]?.id ?? 'acc_grp_6000');
                  setNewAccModalOpen(true);
                }}
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('حساب جديد', 'New Account')}
              </Button>
            ) : null}
          </div>

          <FilterBar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={tx('بحث بكود الحساب أو اسمه...', 'Search by account code or name...')}
            activeChip={nonZeroOnly ? 'active' : 'all'}
            onChipChange={(chip) => setNonZeroOnly(chip === 'active')}
            hasActiveFilters={nonZeroOnly}
            onReset={() => {
              setSearch('');
              setNonZeroOnly(false);
            }}
            chips={[
              {
                id: 'all',
                label: tx('كل الحسابات', 'All Accounts'),
                count: overview?.balances.accounts.length ?? leafAccounts.length,
              },
              { id: 'active', label: tx('ذات الحركات', 'With Activity') },
            ]}
            extra={
              overview ? (
                <div className="text-xs text-[var(--ink-secondary)] tabular-nums">
                  {tx('مدين:', 'Debit:')}{' '}
                  <strong>{formatEgp(overview.balances.total_debits_piasters)}</strong> |{' '}
                  {tx('دائن:', 'Credit:')}{' '}
                  <strong>{formatEgp(overview.balances.total_credits_piasters)}</strong>
                </div>
              ) : null
            }
          />

          {trialView === 'table' ? (
            <DataTable
              columns={trialColumns}
              rows={displayedAccounts}
              getRowKey={(a) => a.account_id}
              loading={loading && !overview}
              loadingText={tx('جاري تحميل ميزان المراجعة...', 'Loading Trial Balance...')}
              caption={tx('ميزان المراجعة', 'Trial Balance')}
            />
          ) : (
            <Card className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--outline-subtle)] px-4 py-3 text-xs">
                <span className="font-bold text-[var(--ink-primary)]">
                  {tx('الهيكل الشجري لدليل الحسابات', 'Hierarchical Chart of Accounts')}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadCoaTree()}
                  icon={<RefreshCw className={`h-3.5 w-3.5 ${coaTreeLoading ? 'animate-spin' : ''}`} />}
                >
                  {t('refresh')}
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">{tx('الحساب', 'Account')}</th>
                      <th className="px-4 py-2.5 font-semibold">{tx('النوع', 'Type')}</th>
                      <th className="px-4 py-2.5 font-semibold">{tx('مدين', 'Debit')}</th>
                      <th className="px-4 py-2.5 font-semibold">{tx('دائن', 'Credit')}</th>
                      <th className="px-4 py-2.5 font-semibold">{tx('الصافي', 'Net')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--outline-subtle)] tabular-nums">
                    {flattenedCoaRows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-6 text-center text-[var(--ink-muted)]">
                          {coaTreeLoading
                            ? tx('جاري تحميل الشجرة...', 'Loading tree...')
                            : tx('لا توجد حسابات مطابقة', 'No matching accounts')}
                        </td>
                      </tr>
                    ) : (
                      flattenedCoaRows.map(({ node, depth }) => (
                        <tr
                          key={node.id}
                          className={
                            node.is_group === 1
                              ? 'bg-[var(--surface-subtle)] font-bold'
                              : 'hover:bg-[var(--surface-hover)]'
                          }
                        >
                          <td className="px-4 py-2.5">
                            <div
                              className="flex items-center gap-2"
                              style={{ paddingInlineStart: `${depth * 18}px` }}
                            >
                              <span className="font-mono text-[var(--ink-secondary)]">
                                {node.code}
                              </span>
                              <span className="text-[var(--ink-primary)]">{node.name}</span>
                              {node.is_group === 1 ? (
                                <Badge tone="info">{tx('مجموعة', 'Group')}</Badge>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-[var(--ink-secondary)]">
                            {ACCOUNT_TYPE_AR[node.account_type] ?? node.account_type}
                          </td>
                          <td className="px-4 py-2.5 text-[var(--ink-secondary)]">
                            {formatEgp(node.debit_piasters)}
                          </td>
                          <td className="px-4 py-2.5 text-[var(--ink-secondary)]">
                            {formatEgp(node.credit_piasters)}
                          </td>
                          <td className="px-4 py-2.5 font-extrabold text-[var(--ink-primary)]">
                            {formatEgp(node.net_balance_piasters)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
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
                <div className="grid gap-3 sm:grid-cols-3">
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
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('مركز التكلفة (اختياري)', 'Cost Center (Optional)')}
                    </label>
                    <select
                      value={jeCostCenterId}
                      onChange={(e) => setJeCostCenterId(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                    >
                      <option value="">{tx('افتراضي الفرع', 'Branch Default')}</option>
                      {leafCostCenters.map((cc) => (
                        <option key={cc.id} value={cc.id}>
                          {cc.code} — {cc.name}
                        </option>
                      ))}
                    </select>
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
                        {leafAccounts.map((a) => (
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
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={previewBusy}
                      onClick={() =>
                        void runLedgerPreview('accounting.journal.post', buildManualJournalPayload(false))
                      }
                      icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      {tx('معاينة القيد', 'Preview Ledger')}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={jeBusy || !canPostJournals}
                      onClick={() => void handlePostManualJournal(undefined, true)}
                    >
                      {tx('حفظ كمسودة', 'Save Draft')}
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
                {journalVouchers.length > 0 ? (
                  <div className="mt-4 space-y-2 border-t border-[var(--outline-subtle)] pt-3">
                    <div className="font-bold text-[var(--ink-primary)]">
                      {tx('سندات القيود اليدوية', 'Manual Journal Vouchers')} ({journalVouchers.length})
                    </div>
                    <div className="max-h-48 space-y-1.5 overflow-y-auto">
                      {journalVouchers.map((jv) => (
                        <div
                          key={jv.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2.5 py-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-bold text-[var(--ink-primary)]">
                              <span className="tabular-nums">{jv.voucher_number}</span>
                              <Badge
                                tone={
                                  jv.docstatus === 1
                                    ? 'success'
                                    : jv.docstatus === 2
                                      ? 'danger'
                                      : 'warning'
                                }
                              >
                                {jv.docstatus === 1
                                  ? tx('معتمد', 'Submitted')
                                  : jv.docstatus === 2
                                    ? tx('ملغي', 'Cancelled')
                                    : tx('مسودة', 'Draft')}
                              </Badge>
                            </div>
                            <div className="truncate text-[11px] text-[var(--ink-muted)]">
                              {jv.entry_date} · {jv.description}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            {jv.docstatus === 0 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="primary"
                                loading={jvLifecycleBusyId === jv.id}
                                onClick={() => void handleJournalVoucherAction(jv.id, 'submit')}
                              >
                                {tx('اعتماد', 'Submit')}
                              </Button>
                            ) : null}
                            {jv.docstatus === 1 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="danger"
                                loading={jvLifecycleBusyId === jv.id}
                                onClick={() => void handleJournalVoucherAction(jv.id, 'cancel')}
                              >
                                {tx('إلغاء', 'Cancel')}
                              </Button>
                            ) : null}
                            {jv.docstatus === 2 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                loading={jvLifecycleBusyId === jv.id}
                                onClick={() => void handleJournalVoucherAction(jv.id, 'amend')}
                              >
                                {tx('تعديل', 'Amend')}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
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
                      value={transferFromAccountId || transferFromRole}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (overview?.cash_and_custody_accounts?.some((a) => a.id === val)) {
                          setTransferFromAccountId(val);
                        } else {
                          setTransferFromAccountId('');
                          setTransferFromRole(val);
                        }
                      }}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                    >
                      {(overview?.cash_and_custody_accounts?.length ?? 0) > 0
                        ? overview?.cash_and_custody_accounts?.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.code} — {acc.name}
                            </option>
                          ))
                        : (
                          <>
                            <option value="cash_drawer">{tx('درج الكاشير', 'Cash Drawer')}</option>
                            <option value="main_safe">{tx('الخزنة الرئيسية', 'Main Safe')}</option>
                            <option value="bank_card_pos">{tx('الفيزا / البنك', 'Bank / Card')}</option>
                            <option value="mobile_wallet">{tx('محفظة إلكترونية', 'Mobile Wallet')}</option>
                            <option value="instapay">{tx('إنستاباي', 'InstaPay')}</option>
                          </>
                        )}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('إلى حساب', 'To Account')}
                    </label>
                    <select
                      value={transferToAccountId || transferToRole}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (overview?.cash_and_custody_accounts?.some((a) => a.id === val)) {
                          setTransferToAccountId(val);
                        } else {
                          setTransferToAccountId('');
                          setTransferToRole(val);
                        }
                      }}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                    >
                      {(overview?.cash_and_custody_accounts?.length ?? 0) > 0
                        ? overview?.cash_and_custody_accounts?.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.code} — {acc.name}
                            </option>
                          ))
                        : (
                          <>
                            <option value="main_safe">{tx('الخزنة الرئيسية', 'Main Safe')}</option>
                            <option value="cash_drawer">{tx('درج الكاشير', 'Cash Drawer')}</option>
                            <option value="bank_card_pos">{tx('الفيزا / البنك', 'Bank / Card')}</option>
                            <option value="mobile_wallet">{tx('محفظة إلكترونية', 'Mobile Wallet')}</option>
                            <option value="instapay">{tx('إنستاباي', 'InstaPay')}</option>
                          </>
                        )}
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
                {journalVouchers.length > 0 ? (
                  <div className="mt-4 space-y-2 border-t border-[var(--outline-subtle)] pt-3">
                    <div className="font-bold text-[var(--ink-primary)]">
                      {tx('سندات القيود اليدوية', 'Manual Journal Vouchers')} ({journalVouchers.length})
                    </div>
                    <div className="max-h-48 space-y-1.5 overflow-y-auto">
                      {journalVouchers.map((jv) => (
                        <div
                          key={jv.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2.5 py-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-bold text-[var(--ink-primary)]">
                              <span className="tabular-nums">{jv.voucher_number}</span>
                              <Badge
                                tone={
                                  jv.docstatus === 1
                                    ? 'success'
                                    : jv.docstatus === 2
                                      ? 'danger'
                                      : 'warning'
                                }
                              >
                                {jv.docstatus === 1
                                  ? tx('معتمد', 'Submitted')
                                  : jv.docstatus === 2
                                    ? tx('ملغي', 'Cancelled')
                                    : tx('مسودة', 'Draft')}
                              </Badge>
                            </div>
                            <div className="truncate text-[11px] text-[var(--ink-muted)]">
                              {jv.entry_date} · {jv.description}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            {jv.docstatus === 0 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="primary"
                                loading={jvLifecycleBusyId === jv.id}
                                onClick={() => void handleJournalVoucherAction(jv.id, 'submit')}
                              >
                                {tx('اعتماد', 'Submit')}
                              </Button>
                            ) : null}
                            {jv.docstatus === 1 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="danger"
                                loading={jvLifecycleBusyId === jv.id}
                                onClick={() => void handleJournalVoucherAction(jv.id, 'cancel')}
                              >
                                {tx('إلغاء', 'Cancel')}
                              </Button>
                            ) : null}
                            {jv.docstatus === 2 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                loading={jvLifecycleBusyId === jv.id}
                                onClick={() => void handleJournalVoucherAction(jv.id, 'amend')}
                              >
                                {tx('تعديل', 'Amend')}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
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
                  {leafAccounts.map((a) => (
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
                  {leafAccounts.map((a) => (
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

          {/* Phase 13: Cost Centers Strip */}
          <Card className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('مراكز التكلفة للفرع', 'Branch Cost Centers')}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {tx(
                    'تصنيف الإيرادات والمصروفات حسب مركز التكلفة وتقارير الأرباح',
                    'Track revenue and expenses by cost center in P&L reports',
                  )}
                </p>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setCcModalOpen(true)}
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('مركز تكلفة', 'Cost Center')}
              </Button>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              {leafCostCenters.length === 0 ? (
                <span className="text-[var(--ink-muted)]">
                  {tx('يتم استخدام مركز التكلفة الافتراضي للفرع تلقائياً.', 'Default branch cost center is used automatically.')}
                </span>
              ) : (
                leafCostCenters.map((cc) => (
                  <Badge key={cc.id} tone={cc.is_default === 1 ? 'info' : 'neutral'}>
                    {cc.code} — {cc.name}
                    {cc.is_default === 1 ? ` (${tx('افتراضي', 'Default')})` : ''}
                  </Badge>
                ))
              )}
            </div>
          </Card>

          {/* Phase 13: AR/AP Payment Entries + Fiscal Years & Period Closing */}
          <div className="grid gap-6 xl:grid-cols-2">
            {/* AR/AP Payment Entries */}
            <Card className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('سندات الدفع والتحصيل', 'AR/AP Payment Entries')}
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {tx(
                      'تحصيل العملاء وسداد الموردين وتوزيع الدفعات على الفواتير',
                      'Customer receipts and supplier payments with invoice allocations',
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadPhase13Operations()}
                    icon={<RefreshCw className={`h-3.5 w-3.5 ${peLoading ? 'animate-spin' : ''}`} />}
                  >
                    {t('refresh')}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setPeType('pay');
                      setPePartyId(props.bootstrap.suppliers[0]?.id ?? '');
                      setPeAmountEgp('');
                      setPeNotes('');
                      setPeAllocMap({});
                      setPeModalOpen(true);
                    }}
                    icon={<Wallet className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('سند دفع', 'Payment Entry')}
                  </Button>
                </div>
              </div>

              {paymentEntries.length === 0 ? (
                <div className="rounded-[var(--radius-card)] bg-[var(--surface-subtle)] p-4 text-center text-xs text-[var(--ink-muted)]">
                  {tx('لا توجد سندات دفع أو تحصيل مسجلة بعد.', 'No payment entries recorded yet.')}
                </div>
              ) : (
                <div className="space-y-2.5 text-xs">
                  {paymentEntries.map((pe) => {
                    const dsLabel = DOCSTATUS_LABELS[pe.docstatus];
                    const partyLabel =
                      partyNameMap.get(`${pe.party_type}:${pe.party_id}`) ?? pe.party_id;
                    return (
                      <div
                        key={pe.payment_entry_id}
                        className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-[var(--ink-primary)]">
                              {pe.voucher_number}
                            </span>
                            <Badge tone={pe.payment_type === 'receive' ? 'success' : 'info'}>
                              {pe.payment_type === 'receive'
                                ? tx('تحصيل عميل', 'Receive')
                                : tx('سداد مورد', 'Pay')}
                            </Badge>
                            <Badge
                              tone={
                                pe.docstatus === 1
                                  ? 'success'
                                  : pe.docstatus === 2
                                    ? 'danger'
                                    : 'warning'
                              }
                            >
                              {tx(dsLabel.ar, dsLabel.en)}
                            </Badge>
                          </div>
                          <span className="font-extrabold text-[var(--ink-primary)] tabular-nums">
                            {formatEgp(pe.paid_amount_piasters)}
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
                          <span>
                            {partyLabel} · {pe.posting_date} ·{' '}
                            {tx('مخصص:', 'Allocated:')} {formatEgp(pe.allocated_amount_piasters)}
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {pe.docstatus === 0 ? (
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                disabled={peBusy}
                                onClick={() => void handleSubmitPaymentEntry(pe.payment_entry_id)}
                              >
                                {tx('اعتماد', 'Submit')}
                              </Button>
                            ) : null}
                            {pe.docstatus === 1 ? (
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                disabled={peBusy}
                                onClick={() => {
                                  setCancelReasonInput('');
                                  setCancelReasonTarget({
                                    kind: 'payment',
                                    id: pe.payment_entry_id,
                                    label: pe.voucher_number,
                                  });
                                }}
                              >
                                {tx('إلغاء', 'Cancel')}
                              </Button>
                            ) : null}
                            {pe.docstatus === 2 ? (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={peBusy}
                                onClick={() => void handleAmendPaymentEntry(pe.payment_entry_id)}
                              >
                                {tx('تعديل', 'Amend')}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* Fiscal Years, Period Closing Voucher & Safe Reopen */}
            <Card className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('السنوات المالية وإقفال الفترات', 'Fiscal Years & Period Closing')}
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {tx(
                      'إقفال الأرباح لحساب 3030 وإعادة الفتح الآمن برقم PIN المالك',
                      'Close P&L to 3030 Retained Earnings or safely reopen with Owner PIN',
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setFyModalOpen(true)}
                    icon={<Calendar className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('سنة مالية', 'Fiscal Year')}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      if (!pcvFiscalYearId && fiscalYears[0]) {
                        setPcvFiscalYearId(fiscalYears[0].id);
                      }
                      setPcvModalOpen(true);
                    }}
                    icon={<Lock className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('إقفال فترة', 'Close Period')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setReopenPeriodId('');
                      setReopenPin('');
                      setReopenReason('');
                      setReopenModalOpen(true);
                    }}
                    icon={<Unlock className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('إعادة فتح', 'Reopen')}
                  </Button>
                </div>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <div className="mb-1.5 font-bold text-[var(--ink-secondary)]">
                    {tx('السنوات المالية', 'Fiscal Years')}
                  </div>
                  {fiscalYears.length === 0 ? (
                    <span className="text-[var(--ink-muted)]">
                      {tx('تُنشأ السنة الميلادية تلقائياً عند أول قيد.', 'Calendar fiscal year is auto-created on first entry.')}
                    </span>
                  ) : (
                    <div className="space-y-1.5">
                      {fiscalYears.map((fy) => (
                        <div
                          key={fy.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-2"
                        >
                          <span className="font-bold text-[var(--ink-primary)]">{fy.name}</span>
                          <span className="text-[var(--ink-secondary)] tabular-nums">
                            {fy.year_start_date} → {fy.year_end_date}
                          </span>
                          <Badge tone={fy.status === 'open' ? 'success' : 'neutral'}>
                            {fy.status === 'open' ? tx('مفتوحة', 'Open') : tx('مقفولة', 'Closed')}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {(overview?.periods ?? []).filter((p) => p.status === 'closed').length > 0 ? (
                  <div>
                    <div className="mb-1.5 font-bold text-[var(--ink-secondary)]">
                      {tx('الفترات المقفولة', 'Closed Periods')}
                    </div>
                    <div className="space-y-1.5">
                      {(overview?.periods ?? [])
                        .filter((p) => p.status === 'closed')
                        .map((p) => (
                          <div
                            key={p.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] px-3 py-2"
                          >
                            <span className="font-bold text-[var(--ink-primary)] tabular-nums">
                              {p.year}-{String(p.month).padStart(2, '0')}
                            </span>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setReopenPeriodId(p.id);
                                setReopenYear(p.year);
                                setReopenMonth(p.month);
                                setReopenPin('');
                                setReopenReason('');
                                setReopenModalOpen(true);
                              }}
                              icon={<Unlock className="h-3 w-3" aria-hidden="true" />}
                            >
                              {tx('إعادة فتح', 'Reopen')}
                            </Button>
                          </div>
                        ))}
                    </div>
                  </div>
                ) : null}

                {pcvList.length > 0 ? (
                  <div>
                    <div className="mb-1.5 font-bold text-[var(--ink-secondary)]">
                      {tx('قسائم إقفال الفترات (3030)', 'Period Closing Vouchers (3030)')}
                    </div>
                    <div className="space-y-1.5">
                      {pcvList.slice(0, 5).map((pcv) => {
                        const dsLabel = DOCSTATUS_LABELS[pcv.docstatus];
                        return (
                          <div
                            key={pcv.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] px-3 py-2 tabular-nums"
                          >
                            <span className="font-mono font-bold text-[var(--ink-primary)]">
                              {pcv.voucher_number}
                            </span>
                            <span className="text-[var(--ink-secondary)]">
                              {pcv.period_start_date} → {pcv.period_end_date}
                            </span>
                            <Badge tone={pcv.docstatus === 1 ? 'success' : pcv.docstatus === 2 ? 'danger' : 'warning'}>
                              {tx(dsLabel.ar, dsLabel.en)} · {formatEgp(pcv.net_income_piasters)}
                            </Badge>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            </Card>
          </div>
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
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('حساب المصروف المحاسبي (للمصروف الإداري)', 'Expense Account (Shift-Free)')}
            </label>
            <select
              value={boExpAccountId}
              onChange={(e) => setBoExpAccountId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {(overview?.balances.accounts ?? [])
                .filter((a) => a.account_type === 'expense' || a.code.startsWith('6') || a.code.startsWith('5'))
                .map((acc) => (
                  <option key={acc.account_id} value={acc.account_id}>
                    {acc.code} — {acc.name}
                  </option>
                ))}
            </select>
          </div>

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
              {tx('الدفع من خزينة / بنك / عهدة (بدون اشتراط وردية)', 'Paid From Cash / Bank / Custody Account')}
            </label>
            <select
              value={boPaidFromAccountId || expPaidFrom}
              onChange={(e) => {
                const val = e.target.value;
                if (overview?.cash_and_custody_accounts?.some((a) => a.id === val)) {
                  setBoPaidFromAccountId(val);
                } else {
                  setBoPaidFromAccountId('');
                  setExpPaidFrom(
                    val as
                      | 'cash_drawer'
                      | 'main_safe'
                      | 'instapay'
                      | 'mobile_wallet'
                      | 'bank_card_pos',
                  );
                }
              }}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {(overview?.cash_and_custody_accounts ?? []).map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.code} — {acc.name}
                </option>
              ))}
              {props.bootstrap.open_shift
                ? (
                    ['cash_drawer', 'main_safe', 'instapay', 'mobile_wallet', 'bank_card_pos'] as const
                  ).map((r) => (
                    <option key={r} value={r}>
                      {ACCOUNT_ROLE_AR[r]} ({tx('وردية POS', 'POS Shift')})
                    </option>
                  ))
                : null}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('وسيلة الدفع', 'Method')}
              </label>
              <select
                value={boPayMethod}
                onChange={(e) => setBoPayMethod(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                <option value="cash">{tx('نقدي', 'Cash')}</option>
                <option value="bank_transfer">{tx('تحويل بنكي', 'Bank')}</option>
                <option value="instapay">{tx('إنستاباي', 'InstaPay')}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('مرجع / إيصال', 'Ref #')}
              </label>
              <input
                type="text"
                value={boRefNo}
                onChange={(e) => setBoRefNo(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              />
            </div>
          </div>

          {leafCostCenters.length > 0 ? (
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('مركز التكلفة (اختياري)', 'Cost Center (Optional)')}
              </label>
              <select
                value={expCostCenterId}
                onChange={(e) => setExpCostCenterId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                <option value="">{tx('افتراضي الفرع', 'Branch Default')}</option>
                {leafCostCenters.map((cc) => (
                  <option key={cc.id} value={cc.id}>
                    {cc.code} — {cc.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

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
              disabled={previewBusy || parseEgpToPiasters(expAmountEgp) <= 0}
              onClick={() =>
                void runLedgerPreview(
                  !props.bootstrap.open_shift || boPaidFromAccountId
                    ? 'accounting.backofficeExpense.create'
                    : 'accounting.expense.record',
                  !props.bootstrap.open_shift || boPaidFromAccountId
                    ? {
                        branch_id: activeBranchId,
                        expense_date: todayStr,
                        expense_account_id: boExpAccountId || 'acc_6010',
                        paid_from_account_id: boPaidFromAccountId || 'acc_1020',
                        amount_piasters: parseEgpToPiasters(expAmountEgp),
                        payment_method: boPayMethod,
                        notes: expNotes.trim() || undefined,
                        save_as_draft: false,
                      }
                    : {
                        branch_id: activeBranchId,
                        shift_id: props.bootstrap.open_shift?.id,
                        category_id: expCategoryId || props.bootstrap.expense_categories[0]?.id,
                        amount_piasters: parseEgpToPiasters(expAmountEgp),
                        paid_from_account_role: expPaidFrom,
                        notes: expNotes.trim() || undefined,
                        entry_date: todayStr,
                      },
                )
              }
              icon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              {tx('معاينة القيد', 'Preview Ledger')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={expBusy || parseEgpToPiasters(expAmountEgp) <= 0}
              onClick={() => void submitExpense(undefined, true)}
            >
              {tx('حفظ كمسودة', 'Save Draft')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={expBusy}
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

      {/* Phase 13: New Account Modal */}
      <Modal
        open={newAccModalOpen}
        title={tx('حساب جديد بالشجرة', 'New Account')}
        onClose={() => setNewAccModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateAccount(e);
          }}
          className="space-y-3 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الحساب الأب (مجموعة)', 'Parent Group Account')}
            </label>
            <select
              value={newAccParentId}
              onChange={(e) => setNewAccParentId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              required
            >
              {groupAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('كود الحساب', 'Account Code')}
              </label>
              <input
                type="text"
                value={newAccCode}
                onChange={(e) => setNewAccCode(e.target.value)}
                placeholder="6090"
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-mono text-[var(--ink-primary)]"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('اسم الحساب', 'Account Name')}
              </label>
              <input
                type="text"
                value={newAccName}
                onChange={(e) => setNewAccName(e.target.value)}
                placeholder={tx('مصروفات صيانة', 'Maintenance Expense')}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
                required
              />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={newAccIsGroup}
              onChange={(e) => setNewAccIsGroup(e.target.checked)}
            />
            <span>{tx('حساب مجموعة رئيسي (لا يقبل الترحيل المباشر)', 'Group account (summary only)')}</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setNewAccModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={newAccBusy} loading={newAccBusy}>
              {tx('حفظ الحساب', 'Save Account')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Phase 13: New Cost Center Modal */}
      <Modal
        open={ccModalOpen}
        title={tx('إنشاء مركز تكلفة', 'New Cost Center')}
        onClose={() => setCcModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateCostCenter(e);
          }}
          className="space-y-3 text-xs"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('الكود', 'Code')}
              </label>
              <input
                type="text"
                value={ccCode}
                onChange={(e) => setCcCode(e.target.value)}
                placeholder="CC-DELIVERY"
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-mono text-[var(--ink-primary)]"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('الاسم', 'Name')}
              </label>
              <input
                type="text"
                value={ccName}
                onChange={(e) => setCcName(e.target.value)}
                placeholder={tx('قسم التوصيل', 'Delivery Unit')}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
                required
              />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={ccIsDefault}
              onChange={(e) => setCcIsDefault(e.target.checked)}
            />
            <span>{tx('تعيين كمركز افتراضي للفرع', 'Set as branch default')}</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setCcModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={ccBusy} loading={ccBusy}>
              {tx('حفظ المركز', 'Save Center')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Phase 13: Cancel Reason Modal (Expenses & Payment Entries) */}
      <Modal
        open={cancelReasonTarget !== null}
        title={tx('تأكيد إلغاء المستند', 'Cancel Document')}
        onClose={() => setCancelReasonTarget(null)}
      >
        <form
          onSubmit={(e) => {
            void handleConfirmCancelDocument(e);
          }}
          className="space-y-3 text-xs"
        >
          <p className="text-[var(--ink-secondary)]">
            {tx(
              `سيتم عكس القيد المحاسبي بالكامل للمستند: ${cancelReasonTarget?.label ?? ''}`,
              `An immutable reversal entry will be posted for: ${cancelReasonTarget?.label ?? ''}`,
            )}
          </p>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('سبب الإلغاء', 'Cancel Reason')}
            </label>
            <input
              type="text"
              value={cancelReasonInput}
              onChange={(e) => setCancelReasonInput(e.target.value)}
              placeholder={tx('مثال: خطأ في المبلغ أو تكرار التسجيل', 'Reason for cancellation')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setCancelReasonTarget(null)}>
              {tx('رجوع', 'Back')}
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={cancelReasonBusy || !cancelReasonInput.trim()}
              loading={cancelReasonBusy}
            >
              {tx('إلغاء', 'Cancel')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Phase 13: AR/AP Payment Entry Modal */}
      <Modal
        open={peModalOpen}
        title={tx('سند دفع / تحصيل جديد', 'New Payment Entry')}
        onClose={() => setPeModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreatePaymentEntry(false);
          }}
          className="space-y-3 text-xs"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('نوع السند', 'Payment Type')}
              </label>
              <select
                value={peType}
                onChange={(e) => {
                  const next = e.target.value === 'receive' ? 'receive' : 'pay';
                  setPeType(next);
                  setPePartyId(
                    next === 'pay'
                      ? (props.bootstrap.suppliers[0]?.id ?? '')
                      : (peCustomers[0]?.id ?? ''),
                  );
                }}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                <option value="pay">{tx('سداد لمورد (دفع)', 'Pay Supplier')}</option>
                <option value="receive">{tx('تحصيل من عميل (قبض)', 'Receive from Customer')}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {peType === 'pay' ? tx('المورد', 'Supplier') : tx('العميل', 'Customer')}
              </label>
              <select
                value={pePartyId}
                onChange={(e) => setPePartyId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
                required
              >
                {peType === 'pay'
                  ? props.bootstrap.suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))
                  : peCustomers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('المبلغ (ج.م)', 'Amount (EGP)')}
              </label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={peAmountEgp}
                onChange={(e) => setPeAmountEgp(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold tabular-nums text-[var(--ink-primary)]"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('الحساب النقدي', 'Account')}
              </label>
              <select
                value={pePaidAccountId || peAccountRole}
                onChange={(e) => {
                  const val = e.target.value;
                  if (overview?.cash_and_custody_accounts?.some((a) => a.id === val)) {
                    setPePaidAccountId(val);
                  } else {
                    setPePaidAccountId('');
                    setPeAccountRole(
                      val as
                        | 'main_safe'
                        | 'cash_drawer'
                        | 'instapay'
                        | 'mobile_wallet'
                        | 'bank_card_pos',
                    );
                  }
                }}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                {(overview?.cash_and_custody_accounts?.length ?? 0) > 0
                  ? overview?.cash_and_custody_accounts?.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.code} — {acc.name}
                      </option>
                    ))
                  : (
                      ['main_safe', 'cash_drawer', 'instapay', 'mobile_wallet', 'bank_card_pos'] as const
                    ).map((role) => (
                      <option key={role} value={role}>
                        {ACCOUNT_ROLE_AR[role]}
                      </option>
                    ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('التاريخ', 'Date')}
              </label>
              <input
                type="date"
                value={peDate}
                onChange={(e) => setPeDate(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              />
            </div>
          </div>

          {peOpenDocs.length > 0 ? (
            <div className="space-y-1.5 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3">
              <div className="font-bold text-[var(--ink-primary)]">
                {tx('تخصيص اختياري على فواتير مفتوحة', 'Optional Invoice Allocations')}
              </div>
              {peOpenDocs.slice(0, 6).map((doc) => (
                <div key={doc.document_id} className="flex items-center justify-between gap-2 tabular-nums">
                  <span className="text-[var(--ink-secondary)]">
                    {doc.document_number} ({tx('متبقي:', 'Due:')} {formatEgp(doc.remaining_piasters)})
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={peAllocMap[doc.document_id] ?? ''}
                    onChange={(e) =>
                      setPeAllocMap((prev) => ({ ...prev, [doc.document_id]: e.target.value }))
                    }
                    className="h-8 w-28 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-center font-bold text-[var(--ink-primary)]"
                  />
                </div>
              ))}
            </div>
          ) : null}

          {leafCostCenters.length > 0 ? (
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('مركز التكلفة (اختياري)', 'Cost Center (Optional)')}
              </label>
              <select
                value={peCostCenterId}
                onChange={(e) => setPeCostCenterId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                <option value="">{tx('افتراضي الفرع', 'Branch Default')}</option>
                {leafCostCenters.map((cc) => (
                  <option key={cc.id} value={cc.id}>
                    {cc.code} — {cc.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('ملاحظات', 'Notes')}
            </label>
            <input
              type="text"
              value={peNotes}
              onChange={(e) => setPeNotes(e.target.value)}
              placeholder={tx('بيان اختياري للسند', 'Optional payment notes')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setPeModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={peBusy || !pePartyId || parseEgpToPiasters(peAmountEgp) <= 0}
              onClick={() => void handleCreatePaymentEntry(true)}
            >
              {tx('حفظ كمسودة', 'Save Draft')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={peBusy || !pePartyId || parseEgpToPiasters(peAmountEgp) <= 0}
              loading={peBusy}
            >
              {tx('اعتماد', 'Submit')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Phase 13: Create Fiscal Year Modal */}
      <Modal
        open={fyModalOpen}
        title={tx('سنة مالية جديدة', 'New Fiscal Year')}
        onClose={() => setFyModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateFiscalYear(e);
          }}
          className="space-y-3 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم السنة المالية', 'Fiscal Year Name')}
            </label>
            <input
              type="text"
              value={fyName}
              onChange={(e) => setFyName(e.target.value)}
              placeholder="FY 2027"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('تاريخ البداية', 'Start Date')}
              </label>
              <input
                type="date"
                value={fyStart}
                onChange={(e) => setFyStart(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('تاريخ النهاية', 'End Date')}
              </label>
              <input
                type="date"
                value={fyEnd}
                onChange={(e) => setFyEnd(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                required
              />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={fyShort}
              onChange={(e) => setFyShort(e.target.checked)}
            />
            <span>{tx('سنة مالية قصيرة / مخصصة', 'Short / Custom Fiscal Year')}</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setFyModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={fyBusy} loading={fyBusy}>
              {tx('حفظ السنة', 'Save Year')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Phase 13: Period Closing Voucher Modal (3030) */}
      <Modal
        open={pcvModalOpen}
        title={tx('قسيمة إقفال فترة (3030)', 'Period Closing Voucher (3030)')}
        onClose={() => setPcvModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleSubmitPeriodClosing(e);
          }}
          className="space-y-3 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('السنة المالية', 'Fiscal Year')}
            </label>
            <select
              value={pcvFiscalYearId}
              onChange={(e) => setPcvFiscalYearId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              required
            >
              {fiscalYears.map((fy) => (
                <option key={fy.id} value={fy.id}>
                  {fy.name} ({fy.year_start_date} → {fy.year_end_date})
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('من تاريخ', 'From Date')}
              </label>
              <input
                type="date"
                value={pcvStart}
                onChange={(e) => setPcvStart(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('إلى تاريخ', 'To Date')}
              </label>
              <input
                type="date"
                value={pcvEnd}
                onChange={(e) => setPcvEnd(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                required
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('ملاحظات الإقفال', 'Closing Remarks')}
            </label>
            <input
              type="text"
              value={pcvRemarks}
              onChange={(e) => setPcvRemarks(e.target.value)}
              placeholder={tx('إقفال حسابات الأرباح والخسائر إلى الأرباح المحتجزة 3030', 'Close P&L to 3030 Retained Earnings')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setPcvModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={pcvBusy || !pcvFiscalYearId}
              loading={pcvBusy}
            >
              {tx('إقفال الفترة', 'Close Period')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Phase 13: Safe Period Reopen Modal (Owner PIN + Reason) */}
      <Modal
        open={reopenModalOpen}
        title={tx('إعادة فتح فترة محاسبية', 'Reopen Accounting Period')}
        onClose={() => setReopenModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleReopenPeriod(e);
          }}
          className="space-y-3 text-xs"
        >
          {!reopenPeriodId ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('السنة', 'Year')}
                </label>
                <input
                  type="number"
                  min="2020"
                  value={reopenYear}
                  onChange={(e) => setReopenYear(Number.parseInt(e.target.value || '2026', 10) || 2026)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الشهر', 'Month')}
                </label>
                <input
                  type="number"
                  min="1"
                  max="12"
                  value={reopenMonth}
                  onChange={(e) => setReopenMonth(Number.parseInt(e.target.value || '1', 10) || 1)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                  required
                />
              </div>
            </div>
          ) : (
            <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums">
              {tx('الفترة:', 'Period:')} {reopenYear}-{String(reopenMonth).padStart(2, '0')}
            </div>
          )}
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('سبب إعادة الفتح (إلزامي)', 'Reopen Reason (Required)')}
            </label>
            <input
              type="text"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder={tx('مثال: تعديل فاتورة متأخرة بعد المراجعة', 'Audit adjustment reason')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('رقم PIN المالك', 'Owner PIN')}
            </label>
            <input
              type="password"
              value={reopenPin}
              onChange={(e) => setReopenPin(e.target.value)}
              placeholder="••••"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setReopenModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={reopenBusy || !reopenPin.trim() || !reopenReason.trim()}
              loading={reopenBusy}
            >
              {tx('إعادة فتح', 'Reopen')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={billModalOpen}
        title={tx('فاتورة مورد (خدمات / مقاولات / أصول ثابتة)', 'New Supplier Bill')}
        onClose={() => setBillModalOpen(false)}
      >
        <form onSubmit={(e) => void handleCreateSupplierBill(e)} className="space-y-3 text-xs">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold">{tx('المورد', 'Supplier')}</label>
              <select
                value={billSupplierId}
                onChange={(e) => setBillSupplierId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                required
              >
                {props.bootstrap.suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">{tx('تاريخ الفاتورة', 'Bill Date')}</label>
              <input
                type="date"
                value={billDate}
                onChange={(e) => setBillDate(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
              />
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold">{tx('نوع البند', 'Line Kind')}</label>
              <select
                value={billLineKind}
                onChange={(e) => {
                  const next = e.target.value as 'service_expense' | 'fixed_asset';
                  setBillLineKind(next);
                  const first = (overview?.balances.accounts ?? []).find((a) =>
                    next === 'fixed_asset' ? a.code.startsWith('15') : a.account_type === 'expense',
                  );
                  if (first) setBillTargetAccountId(first.account_id);
                }}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
              >
                <option value="service_expense">{tx('خدمة / مقاولة (مصروف)', 'Service / Expense')}</option>
                <option value="fixed_asset">{tx('أصل ثابت (ميزانية)', 'Fixed Asset')}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">{tx('الحساب المقابل', 'Target Account')}</label>
              <select
                value={billTargetAccountId}
                onChange={(e) => setBillTargetAccountId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
              >
                {(overview?.balances.accounts ?? [])
                  .filter((a) =>
                    billLineKind === 'fixed_asset'
                      ? a.code.startsWith('15')
                      : a.account_type === 'expense' || a.code.startsWith('6') || a.code.startsWith('5'),
                  )
                  .map((a) => (
                    <option key={a.account_id} value={a.account_id}>
                      {a.code} — {a.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>
          {billLineKind === 'fixed_asset' ? (
            <input
              value={billAssetName}
              onChange={(e) => setBillAssetName(e.target.value)}
              placeholder={tx('اسم الأصل الثابت', 'Fixed asset name')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
            />
          ) : null}
          <input
            value={billLineDesc}
            onChange={(e) => setBillLineDesc(e.target.value)}
            placeholder={tx('وصف الخدمة / البند', 'Line description')}
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
            required
          />
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="number"
              min="1"
              value={billQty}
              onChange={(e) => setBillQty(e.target.value)}
              placeholder={tx('الكمية', 'Qty')}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
            />
            <input
              value={billUnitPriceEgp}
              onChange={(e) => setBillUnitPriceEgp(e.target.value)}
              placeholder={tx('سعر الوحدة (ج.م)', 'Unit Price (EGP)')}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
              required
            />
            <input
              value={billVatEgp}
              onChange={(e) => setBillVatEgp(e.target.value)}
              placeholder={tx('الضريبة (ج.م)', 'VAT (EGP)')}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              value={billInvNo}
              onChange={(e) => setBillInvNo(e.target.value)}
              placeholder={tx('رقم فاتورة المورد (اختياري)', 'Supplier Invoice #')}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
            />
            <input
              value={billNotes}
              onChange={(e) => setBillNotes(e.target.value)}
              placeholder={tx('ملاحظات', 'Notes')}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setBillModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={billBusy} loading={billBusy}>
              {tx('اعتماد الفاتورة', 'Post Bill')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={assetModalOpen}
        title={tx('تسجيل أصل ثابت جديد', 'Register Fixed Asset')}
        onClose={() => setAssetModalOpen(false)}
      >
        <form onSubmit={(e) => void handleRegisterAsset(e)} className="space-y-3 text-xs">
          <input
            value={assetName}
            onChange={(e) => setAssetName(e.target.value)}
            placeholder={tx('اسم الأصل الثابت', 'Fixed asset name')}
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
            required
          />
          <select
            value={assetAccountId}
            onChange={(e) => setAssetAccountId(e.target.value)}
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
          >
            {(overview?.balances.accounts ?? [])
              .filter((a) => a.code.startsWith('15'))
              .map((a) => (
                <option key={a.account_id} value={a.account_id}>
                  {a.code} — {a.name}
                </option>
              ))}
          </select>
          <select
            value={assetPaidFromAccountId}
            onChange={(e) => setAssetPaidFromAccountId(e.target.value)}
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
          >
            <option value="">{tx('تسجيل بسند/قيد لاحق (اختياري)', 'Optional Cash/Safe Account')}</option>
            {(overview?.cash_and_custody_accounts ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} — {a.name}
              </option>
            ))}
          </select>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              value={assetCostEgp}
              onChange={(e) => setAssetCostEgp(e.target.value)}
              placeholder={tx('التكلفة (ج.م)', 'Cost (EGP)')}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
              required
            />
            <input
              type="date"
              value={assetDate}
              onChange={(e) => setAssetDate(e.target.value)}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
            />
          </div>
          <input
            value={assetNotes}
            onChange={(e) => setAssetNotes(e.target.value)}
            placeholder={tx('ملاحظات', 'Notes')}
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setAssetModalOpen(false)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={assetBusy} loading={assetBusy}>
              {tx('حفظ الأصل', 'Save Asset')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
