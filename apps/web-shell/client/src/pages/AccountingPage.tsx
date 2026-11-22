import { useEffect, useState, type FormEvent } from 'react';
import {
  BookOpen,
  Download,
  FileSpreadsheet,
  Lock,
  Plus,
  Receipt,
  RefreshCw,
  Scale,
  TrendingUp,
} from 'lucide-react';
import { HorizontalBarChart, PaymentDonutChart } from '../components/Charts';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import {
  Badge,
  Card,
  Drawer,
  Modal,
  PageHeader,
  StatCard,
} from '../components/UiPrimitives';
import { apiGet, callKernelAction } from '../lib/api';
import {
  ACCOUNT_ROLE_AR,
  ACCOUNT_TYPE_AR,
  PAYMENT_METHOD_AR,
  formatDateShort,
  formatEgp,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import type { AccountingOverviewData, AuthUser, BootstrapData } from '../lib/types';

export function AccountingPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const todayStr = new Date().toISOString().slice(0, 10);
  const monthStartStr = `${todayStr.slice(0, 7)}-01`;

  const [tab, setTab] = useState<'pnl' | 'expenses' | 'trial' | 'journals'>('pnl');
  const [fromDate, setFromDate] = useState<string>(monthStartStr);
  const [toDate, setToDate] = useState<string>(todayStr);
  const [overview, setOverview] = useState<AccountingOverviewData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [nonZeroOnly, setNonZeroOnly] = useState<boolean>(false);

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

  const displayedAccounts = (overview?.balances.accounts ?? []).filter((a) =>
    nonZeroOnly ? a.total_debit_piasters > 0 || a.total_credit_piasters > 0 : true,
  );

  const operatingExpensesOnly = Math.max(
    0,
    (overview?.pnl.total_expense_piasters ?? 0) - (overview?.pnl.cogs_piasters ?? 0),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="المحاسبة والمصروفات والضرائب (NexBooks)"
        subtitle="كل قيد يُنشأ آلياً عند البيع أو المرتجع أو الشراء أو الصرف — مع شجرة الـ 35 حساب وتصدير Excel أوفلاين"
        actions={
          <>
            <a
              href={exportXlsxHref}
              download
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>تصدير Excel (.xlsx)</span>
            </a>
            <a
              href={exportCsvHref}
              download
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              <span>CSV</span>
            </a>
            <button
              type="button"
              onClick={() => {
                setExpCategoryId(props.bootstrap.expense_categories[0]?.id ?? '');
                setExpDrawerOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              <span>تسجيل مصروف</span>
            </button>
          </>
        }
      />

      {/* Date Range & Balance Verification Strip */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-600">الفترة من:</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold tabular-nums"
            />
            <span className="font-semibold text-slate-600">إلى:</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold tabular-nums"
            />
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-bold text-slate-700 hover:bg-slate-100"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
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
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {(
          [
            { id: 'pnl', label: 'الأرباح والخسائر وضريبة 14%' },
            { id: 'expenses', label: `المصروفات اليومية (${overview?.expenses.length ?? 0})` },
            { id: 'trial', label: 'ميزان المراجعة (35 حساب)' },
            { id: 'journals', label: 'سجل القيود والفترات' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-lg px-4 py-2 text-xs font-bold ${
              tab === t.id
                ? 'bg-slate-900 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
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
            {/* VAT 14% Card */}
            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    إقرار ضريبة القيمة المضافة (14% VAT)
                  </h3>
                  <p className="text-xs text-slate-500">
                    ضريبة المخرجات من فواتير البيع ناقص ضريبة المدخلات من فواتير المشتريات
                  </p>
                </div>
                <Badge tone="info">
                  شهر {overview?.month ?? '-'}/{overview?.year ?? '-'}
                </Badge>
              </div>
              <div className="space-y-2.5 text-xs tabular-nums">
                <div className="flex justify-between rounded-lg bg-slate-50 p-3">
                  <span className="font-semibold text-slate-700">المبيعات الخاضعة للضريبة:</span>
                  <strong className="text-slate-900">
                    {formatEgp(overview?.vat.taxable_revenue_piasters ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between rounded-lg bg-slate-50 p-3">
                  <span className="font-semibold text-slate-700">ضريبة المخرجات (المبيعات):</span>
                  <strong className="text-rose-700">
                    {formatEgp(overview?.vat.net_vat_output_piasters ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between rounded-lg bg-slate-50 p-3">
                  <span className="font-semibold text-slate-700">ضريبة المدخلات (المشتريات):</span>
                  <strong className="text-emerald-700">
                    -{formatEgp(overview?.vat.net_vat_input_piasters ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-sm font-extrabold text-indigo-900">
                  <span>صافي الضريبة المستحقة لمصلحة الضرائب:</span>
                  <span>{formatEgp(overview?.vat.net_vat_payable_piasters ?? 0)}</span>
                </div>
              </div>
            </Card>

            {/* Financial Charts */}
            <Card className="p-5 space-y-5">
              <div>
                <h3 className="text-sm font-bold text-slate-900">مقارنة الإيرادات مقابل التكاليف</h3>
                <p className="text-xs text-slate-500">خلال الفترة المختارة</p>
              </div>
              <HorizontalBarChart
                items={[
                  {
                    label: 'صافي الإيرادات',
                    value: Math.max(0, overview?.pnl.total_revenue_piasters ?? 0),
                    formattedValue: formatEgp(overview?.pnl.total_revenue_piasters ?? 0),
                    colorClass: 'bg-indigo-600',
                  },
                  {
                    label: 'تكلفة البضاعة المباعة',
                    value: Math.max(0, overview?.pnl.cogs_piasters ?? 0),
                    formattedValue: formatEgp(overview?.pnl.cogs_piasters ?? 0),
                    colorClass: 'bg-amber-500',
                  },
                  {
                    label: 'المصروفات التشغيلية',
                    value: operatingExpensesOnly,
                    formattedValue: formatEgp(operatingExpensesOnly),
                    colorClass: 'bg-rose-500',
                  },
                ]}
              />
              <div className="border-t border-slate-100 pt-4">
                <h4 className="mb-3 text-xs font-bold text-slate-800">توزيع تحصيل المبيعات</h4>
                <PaymentDonutChart
                  slices={(overview?.payment_breakdown ?? []).map((p, idx) => ({
                    label: PAYMENT_METHOD_AR[p.payment_method] ?? p.payment_method,
                    valuePiasters: Number(p.total_piasters),
                    color: ['#4F46E5', '#0EA5E9', '#10B981', '#F59E0B'][idx % 4] ?? '#4F46E5',
                  }))}
                />
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === 'expenses' ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <h3 className="text-sm font-bold text-slate-900">سجل المصروفات اليومية للفرع</h3>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCatModalOpen(true)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                + فئة مصروف جديدة
              </button>
              <button
                type="button"
                onClick={() => setExpDrawerOpen(true)}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white"
              >
                + تسجيل مصروف
              </button>
            </div>
          </div>

          {!overview || overview.expenses.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              لا توجد مصروفات مسجلة في هذا الفرع حتى الآن.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-semibold">التاريخ</th>
                    <th className="px-4 py-3 font-semibold">الفئة</th>
                    <th className="px-4 py-3 font-semibold">المبلغ</th>
                    <th className="px-4 py-3 font-semibold">سُدّد من</th>
                    <th className="px-4 py-3 font-semibold">الملاحظات</th>
                    <th className="px-4 py-3 font-semibold">بواسطة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.expenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-slate-600">
                        {formatDateShort(exp.created_at)}
                      </td>
                      <td className="px-4 py-3 font-bold text-slate-900">{exp.category_name}</td>
                      <td className="px-4 py-3 font-extrabold text-rose-700 tabular-nums">
                        {formatEgp(exp.amount_piasters)}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {ACCOUNT_ROLE_AR[exp.paid_from_account_role] ?? exp.paid_from_account_role}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{exp.notes ?? '—'}</td>
                      <td className="px-4 py-3 text-slate-600">{exp.created_by_name ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {tab === 'trial' ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 text-xs">
            <div>
              <span className="text-sm font-bold text-slate-900">
                ميزان المراجعة (شجرة الـ 35 حساب القياسية)
              </span>
              {overview ? (
                <div className="mt-0.5 text-slate-500 tabular-nums">
                  مجموع المدين: <strong>{formatEgp(overview.balances.total_debits_piasters)}</strong>{' '}
                  | مجموع الدائن:{' '}
                  <strong>{formatEgp(overview.balances.total_credits_piasters)}</strong>
                </div>
              ) : null}
            </div>
            <label className="flex items-center gap-2 font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={nonZeroOnly}
                onChange={(e) => setNonZeroOnly(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>إظهار الحسابات ذات الحركات فقط</span>
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">الكود</th>
                  <th className="px-4 py-3 font-semibold">اسم الحساب</th>
                  <th className="px-4 py-3 font-semibold">النوع</th>
                  <th className="px-4 py-3 font-semibold">إجمالي مدين</th>
                  <th className="px-4 py-3 font-semibold">إجمالي دائن</th>
                  <th className="px-4 py-3 font-semibold">الرصيد الصافي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {displayedAccounts.map((acc) => (
                  <tr key={acc.account_id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-bold text-slate-600">{acc.code}</td>
                    <td className="px-4 py-2.5 font-bold text-slate-900">{acc.name}</td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {ACCOUNT_TYPE_AR[acc.account_type] ?? acc.account_type}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {formatEgp(acc.total_debit_piasters)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {formatEgp(acc.total_credit_piasters)}
                    </td>
                    <td className="px-4 py-2.5 font-extrabold text-indigo-700">
                      {formatEgp(acc.net_balance_piasters)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {tab === 'journals' ? (
        <div className="space-y-5">
          <Card className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <h3 className="text-sm font-bold text-slate-900">الفترات المحاسبية وإقفال الشهر</h3>
              <p className="text-slate-500">
                بمجرد إقفال الشهر، يُمنع التعديل أو الترحيل المباشر عليه للحفاظ على الميزانية.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleClosePeriod()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 font-bold text-white hover:bg-slate-800"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>إقفال شهر {toDate.slice(0, 7)} الآن</span>
            </button>
          </Card>

          <Card className="p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900">أحدث القيود اليومية التلقائية</h3>
            {!overview || overview.journal_entries.length === 0 ? (
              <p className="text-xs text-slate-400">لا توجد قيود مسجلة بالفرع حتى الآن.</p>
            ) : (
              <div className="space-y-3">
                {overview.journal_entries.map((je) => (
                  <div
                    key={je.id}
                    className="rounded-xl border border-slate-200 p-3.5 text-xs"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <div>
                        <span className="font-extrabold text-indigo-700 tabular-nums">
                          {je.entry_number}
                        </span>
                        <span className="mr-2 font-bold text-slate-900">{je.description}</span>
                      </div>
                      <span className="text-slate-400 tabular-nums">{je.entry_date}</span>
                    </div>
                    <div className="space-y-1 tabular-nums">
                      {je.lines.map((line) => (
                        <div key={line.id} className="flex items-center justify-between gap-3">
                          <span className="text-slate-700">
                            <strong className="text-slate-500">{line.account_code}</strong>{' '}
                            {line.account_name}
                          </span>
                          <div className="flex gap-4">
                            <span
                              className={
                                line.debit_piasters > 0
                                  ? 'font-bold text-emerald-700'
                                  : 'text-slate-300'
                              }
                            >
                              مدين: {formatEgp(line.debit_piasters)}
                            </span>
                            <span
                              className={
                                line.credit_piasters > 0
                                  ? 'font-bold text-rose-700'
                                  : 'text-slate-300'
                              }
                            >
                              دائن: {formatEgp(line.credit_piasters)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}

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
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 font-semibold text-amber-900">
              تنبيه: لا توجد وردية مفتوحة بالفرع. افتح وردية من شاشة الورديات أو الكاشير أولاً.
            </div>
          ) : null}

          <div>
            <label className="mb-1 block font-semibold text-slate-700">بند / فئة المصروف</label>
            <select
              value={expCategoryId}
              onChange={(e) => setExpCategoryId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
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
            <label className="mb-1 block font-semibold text-slate-700">المبلغ (ج.م)</label>
            <input
              type="number"
              min="1"
              step="0.01"
              value={expAmountEgp}
              onChange={(e) => setExpAmountEgp(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              required
            />
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">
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
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
            >
              {(['cash_drawer', 'main_safe', 'instapay', 'mobile_wallet', 'bank_card_pos'] as const).map(
                (r) => (
                  <option key={r} value={r}>
                    {ACCOUNT_ROLE_AR[r]}
                  </option>
                ),
              )}
            </select>
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">البيان / ملاحظات</label>
            <input
              type="text"
              value={expNotes}
              onChange={(e) => setExpNotes(e.target.value)}
              placeholder="مثال: فاتورة كهرباء / مستلزمات تغليف"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setExpDrawerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={expBusy || !props.bootstrap.open_shift}
              className="rounded-lg bg-indigo-600 px-5 py-2 font-bold text-white disabled:opacity-50"
            >
              {expBusy ? 'جاري الحفظ...' : 'تسجيل المصروف'}
            </button>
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
            <label className="mb-1 block font-semibold text-slate-700">اسم الفئة</label>
            <input
              type="text"
              value={newExpCatName}
              onChange={(e) => setNewExpCatName(e.target.value)}
              placeholder="مثال: تسويق وإعلانات ممولة"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              ربط بحساب المصروفات بالشجرة
            </label>
            <select
              value={newExpCatAccountId}
              onChange={(e) => setNewExpCatAccountId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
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
            <button
              type="button"
              onClick={() => setCatModalOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold"
            >
              إلغاء
            </button>
            <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white">
              حفظ الفئة
            </button>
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
        onConfirm={(app) => void submitExpense(app)}
      />
    </div>
  );
}
