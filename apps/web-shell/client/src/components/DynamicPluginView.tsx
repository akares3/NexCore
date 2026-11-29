import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Boxes,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
} from 'lucide-react';
import type { PluginUiFieldDefinition } from '@nexcore/plugin-harness';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Modal,
  PageHeader,
  PluginErrorBoundary,
  StatCard,
  type DataTableColumn,
} from './UiPrimitives';
import {
  postPluginJournalApi,
  readPluginStoreApi,
  writePluginStoreApi,
} from '../lib/api';
import { formatEgp, formatNumber, translateErrorAr } from '../lib/format';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';

type PluginRecordRow = Record<string, unknown> & { id: string; created_at: string };

function formatUnknownText(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  return JSON.stringify(val);
}

function DynamicPluginInner(props: {
  pluginId: string;
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute | `/${string}`) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const plugin = props.bootstrap.catalog?.find((c) => c.id === props.pluginId);
  const [storeData, setStoreData] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Dynamic Record Creation Modal
  const [recordModalOpen, setRecordModalOpen] = useState<boolean>(false);
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [savingRecord, setSavingRecord] = useState<boolean>(false);

  // Quick Journal Posting Modal
  const [journalModalOpen, setJournalModalOpen] = useState<boolean>(false);
  const [glDescription, setGlDescription] = useState<string>('تسجيل حركة تشغيلية للبلجن');
  const [glAmountEgp, setGlAmountEgp] = useState<string>('500');
  const [glPosting, setGlPosting] = useState<boolean>(false);
  const [glError, setGlError] = useState<string | null>(null);

  const loadPluginData = async (): Promise<void> => {
    setLoading(true);
    try {
      const data = await readPluginStoreApi(
        props.pluginId,
        undefined,
        props.bootstrap.active_branch_id,
      );
      setStoreData(data);
    } catch {
      setStoreData({});
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPluginData();
  }, [props.pluginId, props.bootstrap.active_branch_id]);

  const records = useMemo<PluginRecordRow[]>(() => {
    const raw = storeData['records'];
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is PluginRecordRow =>
        typeof item === 'object' && item !== null && typeof (item as Record<string, unknown>)['id'] === 'string',
    );
  }, [storeData]);

  const fields = useMemo<PluginUiFieldDefinition[]>(() => {
    return plugin?.ui_schema?.fields ?? [
      { name: 'reference', label_ar: 'المرجع / البيان', type: 'text', required: true },
      { name: 'amount_piasters', label_ar: 'المبلغ (بالجنيه)', type: 'currency_piasters', required: false },
    ];
  }, [plugin?.ui_schema?.fields]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return records;
    return records.filter((row) =>
      Object.values(row).some((val) => formatUnknownText(val).toLowerCase().includes(q)),
    );
  }, [records, searchQuery]);

  const tableColumns = useMemo<DataTableColumn<PluginRecordRow>[]>(() => {
    const fieldCols: DataTableColumn<PluginRecordRow>[] = fields.map((f) => ({
      key: f.name,
      header: f.label_ar,
      numeric: f.type === 'number' || f.type === 'currency_piasters',
      render: (row) => {
        const val = row[f.name];
        if (val === undefined || val === null || val === '') return '—';
        if (f.type === 'currency_piasters' && typeof val === 'number') {
          return formatEgp(val);
        }
        if (f.type === 'number' && typeof val === 'number') {
          return formatNumber(val);
        }
        if (f.type === 'boolean') {
          return val === true ? 'نعم' : 'لا';
        }
        return formatUnknownText(val);
      },
    }));
    fieldCols.push({
      key: 'created_at',
      header: 'التاريخ',
      render: (row) => String(row.created_at).slice(0, 10),
    });
    return fieldCols;
  }, [fields]);

  const handleOpenAddModal = (): void => {
    const init: Record<string, string> = {};
    for (const f of fields) {
      init[f.name] = f.type === 'boolean' ? 'false' : f.type === 'select' ? (f.options?.[0]?.value ?? '') : '';
    }
    setDraftValues(init);
    setRecordModalOpen(true);
  };

  const handleSaveRecord = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setSavingRecord(true);
    try {
      const nextRow: PluginRecordRow = {
        id: `rec_${Date.now()}`,
        created_at: new Date().toISOString(),
      };
      for (const f of fields) {
        const raw = draftValues[f.name] ?? '';
        if (f.type === 'currency_piasters') {
          const egp = Number(raw);
          nextRow[f.name] = Number.isFinite(egp) ? Math.round(egp * 100) : 0;
        } else if (f.type === 'number') {
          const num = Number(raw);
          nextRow[f.name] = Number.isFinite(num) ? num : 0;
        } else if (f.type === 'boolean') {
          nextRow[f.name] = raw === 'true';
        } else {
          nextRow[f.name] = raw.trim();
        }
      }

      const nextRecords = [nextRow, ...records];
      const nextStore: Record<string, unknown> = {
        ...storeData,
        records: nextRecords,
        total_records: nextRecords.length,
      };
      await writePluginStoreApi(
        props.pluginId,
        nextStore,
        undefined,
        props.bootstrap.active_branch_id,
      );
      setStoreData(nextStore);
      setRecordModalOpen(false);
      props.notify('success', 'تم حفظ السجل في المخزن المعزول للإضافة بنجاح');
    } catch (err) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSavingRecord(false);
    }
  };

  const handlePostJournal = async (): Promise<void> => {
    const amountEgp = parseFloat(glAmountEgp);
    if (Number.isNaN(amountEgp) || amountEgp <= 0) {
      setGlError('يرجى إدخال مبلغ صحيح أكبر من الصفر');
      return;
    }
    const piasters = Math.round(amountEgp * 100);

    setGlPosting(true);
    setGlError(null);

    try {
      await postPluginJournalApi({
        branchId: props.bootstrap.active_branch_id,
        pluginId: props.pluginId,
        description: glDescription.trim() || 'قيد تشغيلي من الإضافة الخارجية',
        lines: [
          { account_code: '5010', debit_piasters: piasters, credit_piasters: 0, memo: 'مصروفات تشغيلية' },
          { account_code: '1020', debit_piasters: 0, credit_piasters: piasters, memo: 'صرف من الخزينة الرئيسية' },
        ],
      });

      const updatedCount = Number(storeData['posted_journals_count'] ?? 0) + 1;
      const nextStore = {
        ...storeData,
        posted_journals_count: updatedCount,
        last_journal_piasters: piasters,
      };
      await writePluginStoreApi(
        props.pluginId,
        nextStore,
        undefined,
        props.bootstrap.active_branch_id,
      );
      setStoreData(nextStore);

      props.notify('success', `تم ترحيل قيد يومية متوازن بمبلغ ${amountEgp} ج.م إلى NexBooks`);
      setJournalModalOpen(false);
    } catch (err) {
      setGlError(translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setGlPosting(false);
    }
  };

  if (!plugin) {
    return (
      <div className="p-8 text-center space-y-4">
        <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200">
          الإضافة غير موجودة أو معطلة
        </h3>
        <p className="text-sm text-slate-500">
          لم يتم العثور على إضافة بالمعرف &quot;{props.pluginId}&quot;. يرجى التحقق من قائمة الإضافات في المتجر.
        </p>
        <Button variant="secondary" onClick={() => props.onNavigate('plugins')}>
          فتح متجر الإضافات
        </Button>
      </div>
    );
  }

  const kpis = plugin.ui_schema?.kpis ?? [];

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <PageHeader
        title={`${plugin.title_ar} (${plugin.brand_name})`}
        subtitle={`${plugin.description_ar} — تعمل بشكل معزول ومربوطة بالجسر المالي الموحد.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadPluginData()}
              icon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />}
            >
              تحديث
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleOpenAddModal}
              icon={<Plus className="h-4 w-4" />}
            >
              إضافة سجل جديد
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setJournalModalOpen(true)}
              icon={<Send className="h-4 w-4" />}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              ترحيل قيد لـ NexBooks
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => props.onNavigate('launcher')}
            >
              العودة للـ Launcher
            </Button>
          </div>
        }
      />

      {/* Schema-Driven KPIs */}
      {kpis.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {kpis.map((kpi) => {
            const rawVal = storeData[kpi.key];
            const displayVal =
              kpi.format === 'currency_egp' && typeof rawVal === 'number'
                ? formatEgp(rawVal)
                : typeof rawVal === 'number'
                  ? formatNumber(rawVal)
                  : rawVal
                    ? formatUnknownText(rawVal)
                    : '0';

            return (
              <StatCard
                key={kpi.key}
                label={kpi.title_ar}
                value={displayVal}
                icon={<Sparkles className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />}
                tone="neutral"
              />
            );
          })}
        </div>
      ) : null}

      {/* Schema-Driven Filter + DataTable */}
      <Card className="p-6 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h4 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Boxes className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />
              <span>جدول السجلات المعزول ({plugin.ui_schema?.primary_table_name ?? 'store.json'})</span>
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              مخزن بيانات مستقل تماماً داخل مجلد البلجن بدون أي وصول لجداول النواة الـ 61.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث في السجلات..."
                className="pr-9 pl-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>
            <Badge tone="info">مخزن معزول ({records.length})</Badge>
          </div>
        </div>

        <DataTable
          columns={tableColumns}
          rows={filteredRecords}
          getRowKey={(row) => row.id}
          emptyTitle="لا توجد سجلات بعد"
          emptyDescription="اضغط «إضافة سجل جديد» لبدء تسجيل العمليات داخل هذه الإضافة."
        />
      </Card>

      {/* Dynamic Add Record Modal */}
      <Modal
        open={recordModalOpen}
        onClose={() => {
          if (!savingRecord) setRecordModalOpen(false);
        }}
        title={`إضافة سجل جديد — ${plugin.title_ar}`}
      >
        <form
          onSubmit={(e) => {
            void handleSaveRecord(e);
          }}
          className="space-y-4 p-2"
        >
          {fields.map((f) => (
            <div key={f.name}>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {f.label_ar}
              </label>
              {f.type === 'select' && f.options ? (
                <select
                  value={draftValues[f.name] ?? ''}
                  onChange={(e) => setDraftValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                  required={f.required}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  {f.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label_ar}
                    </option>
                  ))}
                </select>
              ) : f.type === 'boolean' ? (
                <select
                  value={draftValues[f.name] ?? 'false'}
                  onChange={(e) => setDraftValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  <option value="true">نعم</option>
                  <option value="false">لا</option>
                </select>
              ) : (
                <input
                  type={
                    f.type === 'date'
                      ? 'date'
                      : f.type === 'number' || f.type === 'currency_piasters'
                        ? 'number'
                        : 'text'
                  }
                  step={f.type === 'currency_piasters' ? '0.01' : undefined}
                  required={f.required}
                  value={draftValues[f.name] ?? ''}
                  onChange={(e) => setDraftValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              )}
            </div>
          ))}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setRecordModalOpen(false)}
              disabled={savingRecord}
            >
              إلغاء
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={savingRecord}>
              {savingRecord ? 'جاري الحفظ...' : 'حفظ السجل'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Quick Journal Posting Modal */}
      <Modal
        open={journalModalOpen}
        onClose={() => {
          if (!glPosting) setJournalModalOpen(false);
        }}
        title="ترحيل قيد يومية متوازن إلى دفتر الأستاذ (NexBooks)"
      >
        <div className="space-y-4 p-2">
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300">
            ترحيل محاسبي رسمي بالقرش عبر <code>accounting.journal.postFromPlugin</code>. يضمن التوازن المحاسبي ويسجل معرف البلجن في سجل الرقابة المالي (Audit Logs).
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              وصف القيد المحاسبي:
            </label>
            <input
              type="text"
              value={glDescription}
              onChange={(e) => setGlDescription(e.target.value)}
              disabled={glPosting}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              المبلغ (بالجنيه المصري):
            </label>
            <input
              type="number"
              min="1"
              step="0.01"
              value={glAmountEgp}
              onChange={(e) => setGlAmountEgp(e.target.value)}
              disabled={glPosting}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {glError ? (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              {glError}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setJournalModalOpen(false)}
              disabled={glPosting}
            >
              إلغاء
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handlePostJournal()}
              disabled={glPosting}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {glPosting ? 'جاري الترحيل...' : 'ترحيل القيد الآن'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export function DynamicPluginView(props: {
  pluginId: string;
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute | `/${string}`) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  return (
    <PluginErrorBoundary slotName={`plugin:${props.pluginId}`} resetKey={props.pluginId}>
      <DynamicPluginInner {...props} />
    </PluginErrorBoundary>
  );
}
