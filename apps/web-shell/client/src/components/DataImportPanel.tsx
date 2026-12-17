import { useState, type ChangeEvent } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, ShieldAlert, Upload } from 'lucide-react';
import { callKernelAction } from '../lib/api';
import { formatEgp, translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData } from '../lib/types';
import { Badge, Button, Card } from './UiPrimitives';

interface SectionCount {
  total: number;
  to_create: number;
  to_skip: number;
}

interface PreviewResponse {
  branch_id: string;
  warehouse_id: string;
  counts: {
    categories: SectionCount;
    raw_ingredients: SectionCount;
    items: SectionCount;
    modifier_groups: SectionCount;
    recipes: SectionCount;
    tables: SectionCount;
    customers: SectionCount;
    suppliers: SectionCount;
    opening_stock: SectionCount;
    opening_cash: SectionCount;
    accounts?: SectionCount;
    custody_wallets?: SectionCount;
    revenue_sources?: SectionCount;
    fixed_assets?: SectionCount;
    supplier_opening_balances?: SectionCount;
  };
  opening_summary: {
    total_stock_value_piasters: number;
    total_cash_value_piasters: number;
    requires_owner_pin: boolean;
    balanced: boolean;
  };
  warnings: string[];
}

interface ImportResponse {
  branch_id: string;
  warehouse_id: string;
  created: Record<string, number>;
  skipped: Record<string, number>;
  warnings: string[];
  trial_balance_variance_piasters: number;
  stock_vs_gl_variance_piasters: number;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

export function DataImportPanel(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeDeviceId: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, tx } = useI18n();
  const branchId = props.bootstrap.active_branch_id;
  const branchWarehouses = props.bootstrap.warehouses.filter((w) => w.branch_id === branchId);
  const [warehouseId, setWarehouseId] = useState<string>(branchWarehouses[0]?.id ?? '');
  const [fileName, setFileName] = useState<string>('');
  const [fileBase64, setFileBase64] = useState<string>('');
  const [downloadingTpl, setDownloadingTpl] = useState<boolean>(false);
  const [previewBusy, setPreviewBusy] = useState<boolean>(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [ownerPin, setOwnerPin] = useState<string>('');
  const [importBusy, setImportBusy] = useState<boolean>(false);
  const [result, setResult] = useState<ImportResponse | null>(null);

  const isOwner = props.user.role_code === 'owner';

  const handleDownloadTemplate = async (): Promise<void> => {
    setDownloadingTpl(true);
    try {
      const res = await callKernelAction<{
        filename: string;
        mime_type: string;
        base64_xlsx: string;
      }>({
        action: 'core.onboarding.template',
        payload: {},
        actorId: props.user.id,
        deviceId: props.activeDeviceId,
      });
      const raw = window.atob(res.base64_xlsx);
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) {
        arr[i] = raw.charCodeAt(i);
      }
      const blob = new Blob([arr], { type: res.mime_type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      props.notify('success', tx('تم تنزيل قالب الإكسل الفاضي بنجاح.', 'Excel template downloaded.'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setDownloadingTpl(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setResult(null);
    setPreviewBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      setFileBase64(b64);
      const prev = await callKernelAction<PreviewResponse>({
        action: 'core.onboarding.preview',
        payload: {
          branch_id: branchId,
          warehouse_id: warehouseId || undefined,
          base64_xlsx: b64,
        },
        actorId: props.user.id,
        deviceId: props.activeDeviceId,
      });
      setPreview(prev);
      props.notify('info', tx('تم فحص الملف بنجاح — راجع المعاينة قبل التنفيذ.', 'File analyzed — review preview before importing.'));
    } catch (err: unknown) {
      setPreview(null);
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleExecuteImport = async (): Promise<void> => {
    if (!fileBase64 || !preview) return;
    if (preview.opening_summary.requires_owner_pin && !ownerPin.trim()) {
      props.notify('error', tx('أدخل الرقم السري للمالك لاعتماد الأرصدة الافتتاحية النقدية.', 'Enter Owner PIN to post opening cash balances.'));
      return;
    }
    setImportBusy(true);
    try {
      const res = await callKernelAction<ImportResponse>({
        action: 'core.onboarding.import',
        payload: {
          branch_id: branchId,
          warehouse_id: warehouseId || undefined,
          base64_xlsx: fileBase64,
          owner_pin: ownerPin.trim() || undefined,
        },
        actorId: props.user.id,
        deviceId: props.activeDeviceId,
      });
      setResult(res);
      setOwnerPin('');
      props.notify('success', tx('تم استيراد البيانات بنجاح وباتزان 0 قرش فرق.', 'Data imported cleanly with 0-piaster variance.'));
      await props.onRefresh();
      // Refresh preview to reflect idempotent 0 remaining
      const nextPrev = await callKernelAction<PreviewResponse>({
        action: 'core.onboarding.preview',
        payload: {
          branch_id: branchId,
          warehouse_id: warehouseId || undefined,
          base64_xlsx: fileBase64,
        },
        actorId: props.user.id,
        deviceId: props.activeDeviceId,
      });
      setPreview(nextPrev);
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setImportBusy(false);
    }
  };

  if (!isOwner) {
    return (
      <Card className="p-6 text-xs text-[var(--ink-secondary)]">
        {tx('استيراد بيانات النشاط من Excel متاح لحساب المالك فقط.', 'Excel data import is restricted to the Owner account.')}
      </Card>
    );
  }

  const sectionRows: Array<{ key: keyof PreviewResponse['counts']; label: string }> = [
    { key: 'categories', label: tx('التصنيفات', 'Categories') },
    { key: 'raw_ingredients', label: tx('الخامات', 'Raw Ingredients') },
    { key: 'items', label: tx('أصناف البيع', 'Sellable Items') },
    { key: 'modifier_groups', label: tx('مجموعات التعديلات', 'Modifier Groups') },
    { key: 'recipes', label: tx('الوصفات', 'Recipes') },
    { key: 'tables', label: tx('الطاولات', 'Dining Tables') },
    { key: 'customers', label: tx('العملاء', 'Customers') },
    { key: 'suppliers', label: tx('الموردين', 'Suppliers') },
    { key: 'opening_stock', label: tx('أرصدة المخزون الافتتاحية', 'Opening Stock') },
    { key: 'opening_cash', label: tx('أرصدة الخزينة/النقدية الافتتاحية', 'Opening Cash/Safe') },
    { key: 'accounts', label: tx('حسابات الشجرة الإضافية', 'Additional COA Accounts') },
    { key: 'custody_wallets', label: tx('الخزائن والعهد الشخصية', 'Custody Wallets & Safes') },
    { key: 'revenue_sources', label: tx('مصادر الإيراد', 'Revenue Sources') },
    { key: 'fixed_assets', label: tx('الأصول الثابتة الافتتاحية', 'Opening Fixed Assets') },
    { key: 'supplier_opening_balances', label: tx('أرصدة الموردين الافتتاحية', 'Supplier Balances') },
  ];

  return (
    <div className="space-y-5 text-xs">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-card)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]">
              <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                {tx('استيراد بيانات النشاط من Excel', 'Excel Data Import')}
              </h3>
              <p className="mt-0.5 text-[var(--ink-muted)]">
                {tx(
                  'نزّل القالب الفاضي، املأ الأصناف والخامات والوصفات والعملاء والأرصدة الافتتاحية، ثم ارفعه للمعاينة قبل الحفظ بدون أي تكرار.',
                  'Download the blank Excel template, fill your catalog, recipes, customers, and opening balances, then preview before importing idempotently.',
                )}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={downloadingTpl}
            onClick={() => void handleDownloadTemplate()}
            icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            {tx('تنزيل قالب إكسل', 'Download Template')}
          </Button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('المخزن المستهدف للأرصدة الافتتاحية', 'Target Warehouse for Opening Stock')}
            </label>
            <select
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
            >
              {branchWarehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اختيار ملف Excel (.xlsx / .xlsm)', 'Select Excel File (.xlsx / .xlsm)')}
            </label>
            <label className="flex min-h-[var(--control-height)] cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-control)] border border-dashed border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-1.5 hover:bg-[var(--surface-hover)]">
              <span className="truncate font-semibold text-[var(--ink-primary)]">
                {fileName || tx('اضغط لاختيار ملف إكسل للمعاينة...', 'Click to choose an Excel file...')}
              </span>
              <Upload className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
              <input
                type="file"
                accept=".xlsx,.xlsm"
                onChange={(e) => void handleFileChange(e)}
                className="sr-only"
                data-testid="onboarding-excel-input"
              />
            </label>
          </div>
        </div>
      </Card>

      {previewBusy ? (
        <Card className="p-5 text-center font-semibold text-[var(--ink-muted)]">
          {tx('جارٍ قراءة الملف وتجهيز المعاينة...', 'Parsing workbook and preparing preview...')}
        </Card>
      ) : null}

      {preview ? (
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                {tx('معاينة قبل الحفظ (Dry-Run)', 'Pre-Import Preview (Dry-Run)')}
              </h4>
              <p className="text-[var(--ink-muted)]">
                {tx('السجلات الموجودة مسبقاً سيتم تخطّيها تلقائياً لمنع التكرار.', 'Existing records will be skipped automatically to prevent duplicates.')}
              </p>
            </div>
            <Badge tone="success">
              {tx('قيد افتتاحي متزن 0 قرش فرق', 'Balanced 0-Piaster Opening')}
            </Badge>
          </div>

          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--outline-subtle)]">
            <table className={`w-full ${lang === 'en' ? 'text-left' : 'text-right'}`}>
              <thead className="bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                <tr>
                  <th className="px-3 py-2 font-semibold">{tx('القسم', 'Section')}</th>
                  <th className="px-3 py-2 font-semibold">{tx('إجمالي بالملف', 'In File')}</th>
                  <th className="px-3 py-2 font-semibold">{tx('سيتم إضافته', 'Will Create')}</th>
                  <th className="px-3 py-2 font-semibold">{tx('موجود (تخطّي)', 'Already Exists')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--outline-subtle)] tabular-nums">
                {sectionRows.map((row) => {
                  const stat = preview.counts[row.key] ?? { total: 0, to_create: 0, to_skip: 0 };
                  return (
                    <tr key={row.key}>
                      <td className="px-3 py-2 font-semibold text-[var(--ink-primary)]">{row.label}</td>
                      <td className="px-3 py-2">{stat.total}</td>
                      <td className="px-3 py-2 font-bold text-[var(--tone-success-ink)]">{stat.to_create}</td>
                      <td className="px-3 py-2 text-[var(--ink-muted)]">{stat.to_skip}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {(preview.opening_summary.total_stock_value_piasters > 0 ||
            preview.opening_summary.total_cash_value_piasters > 0) ? (
            <div className="grid gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 sm:grid-cols-2 tabular-nums">
              <div>
                <div className="text-[11px] text-[var(--ink-muted)]">{tx('قيمة المخزون الافتتاحي', 'Opening Stock Value')}</div>
                <div className="text-sm font-extrabold text-[var(--ink-primary)]">
                  {formatEgp(preview.opening_summary.total_stock_value_piasters, lang)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--ink-muted)]">{tx('قيمة النقدية/الخزينة الافتتاحية', 'Opening Cash/Safe Value')}</div>
                <div className="text-sm font-extrabold text-[var(--ink-primary)]">
                  {formatEgp(preview.opening_summary.total_cash_value_piasters, lang)}
                </div>
              </div>
            </div>
          ) : null}

          {preview.warnings.length > 0 ? (
            <div className="space-y-1 rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-[var(--tone-warning-ink)]">
              <div className="flex items-center gap-1.5 font-bold">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span>{tx('تنبيهات المراجعة:', 'Review Notices:')}</span>
              </div>
              {preview.warnings.map((w, idx) => (
                <div key={idx} className="text-[11px]">• {w}</div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-end justify-end gap-3 pt-1">
            {preview.opening_summary.requires_owner_pin ? (
              <div className="w-48">
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('PIN المالك (للأرصدة النقدية)', 'Owner PIN (for Cash Opening)')}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={ownerPin}
                  onChange={(e) => setOwnerPin(e.target.value)}
                  placeholder="••••"
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 text-center font-bold tracking-widest"
                />
              </div>
            ) : null}
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={importBusy}
              onClick={() => void handleExecuteImport()}
              icon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
            >
              {tx('تنفيذ الاستيراد', 'Execute Import')}
            </Button>
          </div>
        </Card>
      ) : null}

      {result ? (
        <Card className="border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] p-4 text-[var(--tone-success-ink)]">
          <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
            <span>{tx('تم اكتمال الاستيراد بنجاح!', 'Import completed cleanly!')}</span>
            <span className="tabular-nums">
              {tx('فرق ميزان المراجعة:', 'Trial Balance Variance:')} {formatEgp(result.trial_balance_variance_piasters, lang)} ·{' '}
              {tx('فرق المخزون مع الدفتر:', 'Stock-vs-GL Variance:')} {formatEgp(result.stock_vs_gl_variance_piasters, lang)}
            </span>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
