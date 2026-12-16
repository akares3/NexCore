import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  FileSpreadsheet,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Modal,
  PageHeader,
  StatCard,
  type DataTableColumn,
} from '../components/UiPrimitives';
import {
  deleteCustomReportApi,
  exportNexReportBlobApi,
  fetchReportDatasetsApi,
  fetchReportsCatalogApi,
  generatePilotReportApi,
  previewCustomReportApi,
  runNexReportApi,
  saveCustomReportApi,
  type CustomReportBlueprintDto,
  type ReportCatalogEntryDto,
  type ReportDatasetDefDto,
  type ReportExecutionResultDto,
} from '../lib/api';
import { formatEgp, formatNumber, translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData } from '../lib/types';

export function ReportsPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeTab?: string;
  onTabChange?: (tab: string) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const todayStr = new Date().toISOString().slice(0, 10);
  const monthStartStr = `${todayStr.slice(0, 7)}-01`;

  const [catalog, setCatalog] = useState<ReportCatalogEntryDto[]>([]);
  const [selectedId, setSelectedId] = useState<string>(props.activeTab ?? 'balance_sheet');
  const [filters, setFilters] = useState<Record<string, string>>({
    from_date: monthStartStr,
    to_date: todayStr,
    as_of_date: todayStr,
    branch_id: props.bootstrap.active_branch_id,
    party_type: 'all',
    group_by: 'item',
    sort_dir: 'desc',
    limit: '300',
  });
  const [reportResult, setReportResult] = useState<ReportExecutionResultDto | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  // Developer-PIN Custom Report Studio
  const [studioOpen, setStudioOpen] = useState<boolean>(false);
  const [datasets, setDatasets] = useState<ReportDatasetDefDto[]>([]);
  const [pilotPrompt, setPilotPrompt] = useState<string>('');
  const [draftTitleAr, setDraftTitleAr] = useState<string>('');
  const [draftTitleEn, setDraftTitleEn] = useState<string>('');
  const [draftDataset, setDraftDataset] = useState<string>('sales_items');
  const [draftGroupBy, setDraftGroupBy] = useState<string>('item_name');
  const [draftSortBy, setDraftSortBy] = useState<string>('gross_profit_piasters');
  const [draftCols, setDraftCols] = useState<string[]>([]);
  const [developerPin, setDeveloperPin] = useState<string>('');
  const [studioBusy, setStudioBusy] = useState<boolean>(false);

  // Developer PIN Delete Confirmation
  const [deleteTarget, setDeleteTarget] = useState<ReportCatalogEntryDto | null>(null);
  const [deletePin, setDeletePin] = useState<string>('');

  const activeBranchId = props.bootstrap.active_branch_id;

  const loadCatalog = async (): Promise<ReportCatalogEntryDto[]> => {
    const res = await fetchReportsCatalogApi(activeBranchId);
    setCatalog(res.reports);
    if (res.reports.length > 0 && !res.reports.some((r) => r.id === selectedId)) {
      const firstId = res.reports[0]!.id;
      setSelectedId(firstId);
      return res.reports;
    }
    return res.reports;
  };

  const executeReport = async (
    reportId: string,
    activeFilters: Record<string, string>,
  ): Promise<void> => {
    setLoading(true);
    try {
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(activeFilters)) {
        if (v !== '' && v !== undefined) {
          cleaned[k] = k === 'limit' ? Number.parseInt(v, 10) || 200 : v;
        }
      }
      const data = await runNexReportApi({
        reportId,
        filters: cleaned,
        branchId: activeBranchId,
      });
      setReportResult(data);
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const syncedFilters: Record<string, string> = {
      ...filters,
      branch_id: activeBranchId,
    };
    setFilters(syncedFilters);
    void (async () => {
      try {
        const list = await loadCatalog();
        const target =
          (props.activeTab && list.find((r) => r.id === props.activeTab)?.id) ??
          list.find((r) => r.id === selectedId)?.id ??
          list[0]?.id;
        if (target) {
          setSelectedId(target);
          await executeReport(target, syncedFilters);
        }
      } catch (err: unknown) {
        props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
      }
    })();
  }, [activeBranchId]);

  const activeEntry = useMemo(
    () => catalog.find((r) => r.id === selectedId) ?? catalog[0] ?? null,
    [catalog, selectedId],
  );

  const handleSelectReport = (entry: ReportCatalogEntryDto): void => {
    setSelectedId(entry.id);
    props.onTabChange?.(entry.id);
    const merged: Record<string, string> = { ...filters };
    if (entry.default_filters) {
      for (const [k, v] of Object.entries(entry.default_filters)) {
        if (k === 'branch_id' && props.user.role_code === 'manager') continue;
        merged[k] = String(v);
      }
      setFilters(merged);
    }
    void executeReport(entry.id, merged);
  };

  const handleExport = async (format: 'csv' | 'xlsx'): Promise<void> => {
    if (!activeEntry) return;
    try {
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(filters)) {
        if (v !== '') cleaned[k] = k === 'limit' ? Number.parseInt(v, 10) || 200 : v;
      }
      const blob = await exportNexReportBlobApi({
        reportId: activeEntry.id,
        format,
        filters: cleaned,
        branchId: activeBranchId,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nexreport-${activeEntry.id}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      props.notify('success', tx('تم تصدير التقرير بنجاح', 'Report exported'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  };

  const openStudio = async (): Promise<void> => {
    setStudioOpen(true);
    try {
      const dsList = await fetchReportDatasetsApi();
      setDatasets(dsList);
      const first = dsList[0];
      if (first && draftCols.length === 0) {
        setDraftDataset(first.id);
        setDraftCols(first.columns.map((c) => c.key));
      }
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  };

  const handlePilotGenerateDraft = async (): Promise<void> => {
    setStudioBusy(true);
    try {
      const res = await generatePilotReportApi({
        branchId: activeBranchId,
        prompt: pilotPrompt,
      });
      const bp = res.proposal.blueprint;
      setDraftTitleAr(bp.title_ar);
      setDraftTitleEn(bp.title_en);
      setDraftDataset(bp.dataset);
      setDraftGroupBy(bp.group_by ?? '');
      setDraftSortBy(bp.sort_by ?? '');
      setDraftCols([...bp.columns]);
      props.notify('info', lang === 'en' ? res.proposal.summary_en : res.proposal.summary_ar);
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setStudioBusy(false);
    }
  };

  const buildStudioBlueprint = (): Record<string, unknown> => {
    const ds = datasets.find((d) => d.id === draftDataset);
    return {
      title_ar: draftTitleAr.trim() || ds?.title_ar || 'تقرير مخصص',
      title_en: draftTitleEn.trim() || ds?.title_en || 'Custom Report',
      description_ar: pilotPrompt.trim() || ds?.title_ar || 'تقرير ديناميكي مخصص',
      description_en: ds?.title_en || 'Dynamic custom report',
      dataset: draftDataset,
      columns: draftCols.length > 0 ? draftCols : (ds?.columns.map((c) => c.key) ?? []),
      filter_keys: ds?.supported_filters ?? ['from_date', 'to_date', 'branch_id'],
      group_by: draftGroupBy || null,
      sort_by: draftSortBy || null,
      sort_dir: 'desc',
      allowed_roles: ['owner', 'accountant', 'manager'],
    };
  };

  const handleStudioPreview = async (): Promise<void> => {
    setStudioBusy(true);
    try {
      const bp = buildStudioBlueprint();
      const preview = await previewCustomReportApi({
        blueprint: bp,
        filters,
        branchId: activeBranchId,
      });
      setReportResult(preview);
      props.notify('success', tx('تم تشغيل المعاينة الحية', 'Live preview loaded'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setStudioBusy(false);
    }
  };

  const handleStudioSave = async (): Promise<void> => {
    setStudioBusy(true);
    try {
      const bp = buildStudioBlueprint();
      const saved: CustomReportBlueprintDto = await saveCustomReportApi({
        branchId: activeBranchId,
        developerPin,
        blueprint: bp,
      });
      setStudioOpen(false);
      setDeveloperPin('');
      await loadCatalog();
      setSelectedId(saved.id);
      await executeReport(saved.id, filters);
      props.notify('success', tx('تم تثبيت التقرير في NexReports', 'Custom report saved'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setStudioBusy(false);
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!deleteTarget) return;
    try {
      await deleteCustomReportApi({ reportId: deleteTarget.id, developerPin: deletePin });
      setDeleteTarget(null);
      setDeletePin('');
      const updated = await loadCatalog();
      if (updated[0]) {
        setSelectedId(updated[0].id);
        await executeReport(updated[0].id, filters);
      }
      props.notify('success', tx('تم حذف التقرير المخصص', 'Custom report deleted'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  };

  const formatCell = (value: unknown, format: string): string => {
    if (value === null || value === undefined || value === '') return '—';
    const num = Number(value);
    if (format === 'currency_piasters' && Number.isFinite(num)) {
      return formatEgp(num, lang);
    }
    if (format === 'bps_percent' && Number.isFinite(num)) {
      return `${(num / 100).toFixed(2)}%`;
    }
    if (format === 'integer' && Number.isFinite(num)) {
      return formatNumber(num);
    }
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '—';
  };

  const tableColumns = useMemo<DataTableColumn<Record<string, unknown>>[]>(() => {
    if (!reportResult) return [];
    return reportResult.columns.map((col) => ({
      key: col.key,
      header: lang === 'en' ? col.label_en : col.label_ar,
      align:
        col.format === 'currency_piasters' || col.format === 'bps_percent' || col.format === 'integer'
          ? 'end'
          : 'start',
      render: (row) => (
        <span className={col.format === 'currency_piasters' ? 'font-semibold tabular-nums' : ''}>
          {formatCell(row[col.key], col.format)}
        </span>
      ),
    }));
  }, [reportResult, lang]);

  const activeDs = datasets.find((d) => d.id === draftDataset);

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('reportsTitle')}
        subtitle={tx(
          'مركز التقارير الديناميكية — تحليلات مالية ومخزنية وربحية وتقارير مخصصة بالفلاتر',
          'Dynamic filtered ERPNext Layer A reports & Developer custom report hub',
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                void openStudio();
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('createCustomReport')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleExport('csv')}
              disabled={!activeEntry}
            >
              <Download className="h-3.5 w-3.5" />
              {t('exportCsv')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleExport('xlsx')}
              disabled={!activeEntry}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {t('exportExcel')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => window.print()}
            >
              <Printer className="h-3.5 w-3.5" />
              {t('print')}
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Catalog List */}
        <Card className="space-y-2 lg:col-span-3">
          <div className="flex items-center justify-between border-b border-[var(--outline-subtle)] pb-2">
            <span className="text-xs font-bold text-[var(--ink-secondary)]">
              {tx('دليل التقارير', 'Report Directory')}
            </span>
            <Badge tone="neutral">{catalog.length}</Badge>
          </div>
          <div className="space-y-1">
            {catalog.map((entry) => {
              const active = activeEntry?.id === entry.id;
              return (
                <div
                  key={entry.id}
                  className={`flex items-center justify-between gap-1 rounded-[var(--radius-control)] border px-2.5 py-2 text-xs transition-colors ${
                    active
                      ? 'border-[var(--ink-primary)] bg-[var(--surface-subtle)] font-bold'
                      : 'border-transparent hover:bg-[var(--surface-subtle)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectReport(entry)}
                    className="flex flex-1 items-center gap-2 text-start"
                  >
                    <BarChart3 className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                    <span className="truncate">{lang === 'en' ? entry.title_en : entry.title_ar}</span>
                  </button>
                  {entry.kind === 'custom' ? (
                    <button
                      type="button"
                      title={tx('حذف التقرير', 'Delete')}
                      onClick={() => setDeleteTarget(entry)}
                      className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--tone-danger-ink)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Card>

        {/* Right Dynamic Report Viewer */}
        <div className="space-y-4 lg:col-span-9">
          {activeEntry ? (
            <Card className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                    {lang === 'en' ? activeEntry.title_en : activeEntry.title_ar}
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {lang === 'en' ? activeEntry.description_en : activeEntry.description_ar}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => void executeReport(activeEntry.id, filters)}
                  disabled={loading}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  {tx('تشغيل التقرير', 'Run Report')}
                </Button>
              </div>

              {/* Dynamic Filter Bar */}
              <div className="grid grid-cols-2 gap-2 border-t border-[var(--outline-subtle)] pt-3 sm:grid-cols-4">
                {activeEntry.filters.map((f) => {
                  const val = filters[f.key] ?? '';
                  const label = lang === 'en' ? f.label_en : f.label_ar;

                  if (f.key === 'branch_id') {
                    return (
                      <label key={f.key} className="space-y-1 text-xs">
                        <span className="block font-semibold text-[var(--ink-secondary)]">{label}</span>
                        <select
                          value={props.user.role_code === 'manager' ? activeBranchId : val}
                          disabled={props.user.role_code === 'manager'}
                          onChange={(e) => setFilters({ ...filters, branch_id: e.target.value })}
                          className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs"
                        >
                          {props.user.role_code !== 'manager' ? (
                            <option value="all">{tx('كل الفروع', 'All Branches')}</option>
                          ) : null}
                          {(props.bootstrap.all_branches ?? props.bootstrap.branches).map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  if (f.key === 'account_id') {
                    return (
                      <label key={f.key} className="space-y-1 text-xs">
                        <span className="block font-semibold text-[var(--ink-secondary)]">{label}</span>
                        <select
                          value={val}
                          onChange={(e) => setFilters({ ...filters, account_id: e.target.value })}
                          className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs"
                        >
                          <option value="">{t('all')}</option>
                          {props.bootstrap.accounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.code} — {acc.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  if (f.key === 'warehouse_id') {
                    return (
                      <label key={f.key} className="space-y-1 text-xs">
                        <span className="block font-semibold text-[var(--ink-secondary)]">{label}</span>
                        <select
                          value={val}
                          onChange={(e) => setFilters({ ...filters, warehouse_id: e.target.value })}
                          className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs"
                        >
                          <option value="">{t('all')}</option>
                          {(props.bootstrap.all_warehouses ?? props.bootstrap.warehouses).map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  if (f.key === 'category_id') {
                    return (
                      <label key={f.key} className="space-y-1 text-xs">
                        <span className="block font-semibold text-[var(--ink-secondary)]">{label}</span>
                        <select
                          value={val}
                          onChange={(e) => setFilters({ ...filters, category_id: e.target.value })}
                          className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs"
                        >
                          <option value="">{t('all')}</option>
                          {props.bootstrap.categories.map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {cat.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  if (f.key === 'item_id') {
                    return (
                      <label key={f.key} className="space-y-1 text-xs">
                        <span className="block font-semibold text-[var(--ink-secondary)]">{label}</span>
                        <select
                          value={val}
                          onChange={(e) => setFilters({ ...filters, item_id: e.target.value })}
                          className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs"
                        >
                          <option value="">{t('all')}</option>
                          {props.bootstrap.stock_matrix.items.map((item) => (
                            <option key={item.item_id} value={item.item_id}>
                              {item.name} ({item.sku})
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  if (f.options) {
                    return (
                      <label key={f.key} className="space-y-1 text-xs">
                        <span className="block font-semibold text-[var(--ink-secondary)]">{label}</span>
                        <select
                          value={val}
                          onChange={(e) => setFilters({ ...filters, [f.key]: e.target.value })}
                          className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs"
                        >
                          {f.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {lang === 'en' ? opt.label_en : opt.label_ar}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  return (
                    <label key={f.key} className="space-y-1 text-xs">
                      <span className="block font-semibold text-[var(--ink-secondary)]">{label}</span>
                      <input
                        type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
                        value={val}
                        onChange={(e) => setFilters({ ...filters, [f.key]: e.target.value })}
                        className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs"
                      />
                    </label>
                  );
                })}
              </div>
            </Card>
          ) : null}

          {reportResult?.parity ? (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border px-3 py-2 text-xs font-bold ${
                reportResult.parity.ok
                  ? 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]'
                  : 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]'
              }`}
            >
              <span>
                {reportResult.parity.ok
                  ? tx('تطابق محاسبي كامل (0 قرش فرق)', 'Verified Zero-Piaster Parity')
                  : tx('تنبيه عدم تطابق محاسبي', 'Parity Mismatch Warning')}
              </span>
              <span className="tabular-nums">
                {reportResult.parity.left_label}: {formatEgp(reportResult.parity.left_piasters, lang)} ·{' '}
                {reportResult.parity.right_label}: {formatEgp(reportResult.parity.right_piasters, lang)}
              </span>
            </div>
          ) : null}

          {reportResult ? (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {reportResult.kpis.map((kpi) => (
                  <StatCard
                    key={kpi.key}
                    label={lang === 'en' ? kpi.label_en : kpi.label_ar}
                    value={formatCell(kpi.value, kpi.format)}
                    icon={<BarChart3 className="h-4 w-4" aria-hidden="true" />}
                  />
                ))}
              </div>

              <Card>
                <DataTable<Record<string, unknown>>
                  columns={tableColumns}
                  rows={reportResult.rows}
                  getRowKey={(_row, idx) => `${reportResult.report_id}-${idx}`}
                  emptyTitle={t('noData')}
                />
              </Card>
            </>
          ) : null}
        </div>
      </div>

      {/* Developer-PIN Custom Report Studio Modal */}
      <Modal
        open={studioOpen}
        onClose={() => setStudioOpen(false)}
        title={tx('مصمم التقارير المخصصة — رمز المطور', 'Custom Report Studio')}
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5 space-y-2">
            <div className="flex items-center gap-1.5 font-bold">
              <Sparkles className="h-3.5 w-3.5" />
              {tx('إنشاء فوري عبر NexPilot', 'Design with NexPilot')}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={pilotPrompt}
                onChange={(e) => setPilotPrompt(e.target.value)}
                placeholder={tx('مثال: تقرير أعلى أصناف ربحية أو مصروفات الفروع', 'Describe report goal...')}
                className="h-9 flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => void handlePilotGenerateDraft()}
                disabled={studioBusy}
              >
                {tx('اقتراح تقرير', 'Generate Draft')}
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="font-semibold">{tx('اسم التقرير (عربي)', 'Title (AR)')}</span>
              <input
                type="text"
                value={draftTitleAr}
                onChange={(e) => setDraftTitleAr(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold">{tx('اسم التقرير (EN)', 'Title (EN)')}</span>
              <input
                type="text"
                value={draftTitleEn}
                onChange={(e) => setDraftTitleEn(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2"
              />
            </label>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1">
              <span className="font-semibold">{tx('مصدر البيانات', 'Dataset')}</span>
              <select
                value={draftDataset}
                onChange={(e) => {
                  const next = datasets.find((d) => d.id === e.target.value);
                  setDraftDataset(e.target.value);
                  setDraftCols(next ? next.columns.map((c) => c.key) : []);
                  setDraftGroupBy('');
                  setDraftSortBy('');
                }}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2"
              >
                {datasets.map((ds) => (
                  <option key={ds.id} value={ds.id}>
                    {lang === 'en' ? ds.title_en : ds.title_ar}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold">{tx('تجميع حسب', 'Group By')}</span>
              <select
                value={draftGroupBy}
                onChange={(e) => setDraftGroupBy(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2"
              >
                <option value="">{tx('بدون تجميع', 'None')}</option>
                {(activeDs?.columns ?? []).filter((c) => !c.numeric).map((c) => (
                  <option key={c.key} value={c.key}>
                    {lang === 'en' ? c.label_en : c.label_ar}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold">{tx('ترتيب حسب', 'Sort By')}</span>
              <select
                value={draftSortBy}
                onChange={(e) => setDraftSortBy(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2"
              >
                <option value="">{tx('افتراضي', 'Default')}</option>
                {(activeDs?.columns ?? []).map((c) => (
                  <option key={c.key} value={c.key}>
                    {lang === 'en' ? c.label_en : c.label_ar}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="flex items-center gap-1 font-semibold">
              <Lock className="h-3 w-3" />
              {tx('رمز المطور (مطلوب للحفظ الدائم)', 'Developer PIN (Required to Save)')}
            </span>
            <input
              type="password"
              value={developerPin}
              onChange={(e) => setDeveloperPin(e.target.value)}
              placeholder={tx('أدخل رمز المطور', 'Developer PIN')}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2"
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => void handleStudioPreview()} disabled={studioBusy}>
              {tx('معاينة حية', 'Preview')}
            </Button>
            <Button type="button" variant="primary" onClick={() => void handleStudioSave()} disabled={studioBusy}>
              {tx('حفظ التقرير', 'Save Report')}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Custom Report Confirmation Modal */}
      <Modal
        open={deleteTarget !== null}
        onClose={() => {
          setDeleteTarget(null);
          setDeletePin('');
        }}
        title={tx('حذف تقرير مخصص', 'Delete Custom Report')}
      >
        <div className="space-y-3 text-xs">
          <p>{deleteTarget ? (lang === 'en' ? deleteTarget.title_en : deleteTarget.title_ar) : ''}</p>
          <input
            type="password"
            value={deletePin}
            onChange={(e) => setDeletePin(e.target.value)}
            placeholder="Developer PIN"
            className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>
              {t('cancel')}
            </Button>
            <Button type="button" variant="danger" onClick={() => void handleConfirmDelete()}>
              {t('delete')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
