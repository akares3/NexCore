import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Printer, RefreshCw, RotateCcw, Save } from 'lucide-react';
import {
  callKernelAction,
  fetchPrintHardwareConfigApi,
  fetchPrintQueueApi,
  retryFailedPrintJobsApi,
  savePrintHardwareConfigApi,
  testPrintHardwareApi,
} from '../lib/api';
import { formatNumber, formatPiastersInput, parseEgpToPiasters, translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AuthUser,
  BootstrapData,
  BranchLetterheadConfig,
  PrintHardwareConfigDto,
  PrintPaperWidth,
  PrintQueueJobDto,
  PrintStationProfileDto,
  PrintTemplateKind,
  ReceiptTemplateDefinition,
} from '../lib/types';
import {
  PrintPortal,
  ReceiptPreviewSurface,
  type PrintJobSpec,
  type PrintableOrderData,
} from './PrintPortal';
import { Badge, Button, Card } from './UiPrimitives';

const SAMPLE_PREVIEW_ORDER: PrintableOrderData = {
  order_number: 'ORD-PREVIEW-001',
  order_type: 'delivery',
  status: 'completed',
  created_at: new Date().toISOString(),
  cashier_name: 'أحمد — الكاشير',
  table_code: 'T-04',
  customer_name: 'عميل تجريبي',
  customer_phone: '01001234567',
  customer_address: '14 شارع التحرير، الدور الثالث',
  subtotal_piasters: 25000,
  discount_piasters: 1500,
  delivery_fee_piasters: 2500,
  tax_piasters: 3290,
  total_piasters: 29290,
  paid_piasters: 30000,
  items: [
    { item_name: 'لاتيه مثلج كراميل', quantity: 2, unit_price_piasters: 8500, line_total_piasters: 17000 },
    { item_name: 'تشيز كيك لوتس', quantity: 1, unit_price_piasters: 8000, line_total_piasters: 8000 },
  ],
  payments: [
    { payment_method: 'cash', amount_piasters: 29290, cash_tendered_piasters: 30000, change_piasters: 710 },
  ],
};

export function PrintSettingsPanel(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeDeviceId: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const branchId = props.bootstrap.active_branch_id;
  const printConfig = props.bootstrap.print_config;
  const templates = printConfig?.templates ?? [];

  const [lhName, setLhName] = useState<string>(printConfig?.letterhead.display_name ?? '');
  const [lhPhone, setLhPhone] = useState<string>(printConfig?.letterhead.phone ?? '');
  const [lhAddress, setLhAddress] = useState<string>(printConfig?.letterhead.address ?? '');
  const [lhTaxId, setLhTaxId] = useState<string>(printConfig?.letterhead.tax_id ?? '');
  const [lhFooterNote, setLhFooterNote] = useState<string>(printConfig?.letterhead.footer_note ?? '');
  const [lhDeliveryFeeEgp, setLhDeliveryFeeEgp] = useState<string>(
    formatPiastersInput(printConfig?.letterhead.default_delivery_fee_piasters ?? 0),
  );
  const [lhShowLogo, setLhShowLogo] = useState<boolean>(printConfig?.letterhead.show_logo ?? true);
  const [lhPaper, setLhPaper] = useState<PrintPaperWidth>(
    printConfig?.letterhead.default_paper_width ?? '80mm',
  );
  const [savingLh, setSavingLh] = useState<boolean>(false);

  const [selectedTplId, setSelectedTplId] = useState<string>(
    templates[0]?.id ?? 'thermal_80_customer',
  );
  const selectedTpl = templates.find((item) => item.id === selectedTplId) ?? templates[0];

  const [tplNameAr, setTplNameAr] = useState<string>(selectedTpl?.name_ar ?? '');
  const [tplKind, setTplKind] = useState<PrintTemplateKind>(
    selectedTpl?.kind ?? 'customer_receipt',
  );
  const [tplPaper, setTplPaper] = useState<PrintPaperWidth>(selectedTpl?.paper_width ?? '80mm');
  const [tplHeader, setTplHeader] = useState<string>(selectedTpl?.header_title_ar ?? '');
  const [tplReturnHeader, setTplReturnHeader] = useState<string>(
    selectedTpl?.return_title_ar ?? 'إشعار مرتجع',
  );
  const [tplFooter, setTplFooter] = useState<string>(
    selectedTpl?.footer_text ?? 'Powered by ©Nex Solutions',
  );
  const [tplShowLogo, setTplShowLogo] = useState<boolean>(selectedTpl?.show_logo ?? true);
  const [tplShowPrices, setTplShowPrices] = useState<boolean>(selectedTpl?.show_prices ?? true);
  const [tplShowCustomer, setTplShowCustomer] = useState<boolean>(
    selectedTpl?.show_customer ?? true,
  );
  const [tplShowVat, setTplShowVat] = useState<boolean>(selectedTpl?.show_vat ?? true);
  const [creatingCustom, setCreatingCustom] = useState<boolean>(false);
  const [customId, setCustomId] = useState<string>('');
  const [savingTpl, setSavingTpl] = useState<boolean>(false);
  const [testPrintJob, setTestPrintJob] = useState<PrintJobSpec | null>(null);

  // Thermal Printer Hardware Settings state
  const initialHw =
    props.bootstrap.hardware_print_config ?? props.bootstrap.print_hardware_config;
  const [hwTransportMode, setHwTransportMode] = useState<PrintHardwareConfigDto['transport_mode']>(
    initialHw?.transport_mode ?? 'browser_preview',
  );
  const [hwPaperWidth, setHwPaperWidth] = useState<'80mm' | '58mm'>(
    initialHw?.paper_width ?? '80mm',
  );
  const [hwTcpHost, setHwTcpHost] = useState<string>(initialHw?.tcp_host ?? '192.168.1.50');
  const [hwTcpPort, setHwTcpPort] = useState<string>(String(initialHw?.tcp_port ?? 9100));
  const [hwWindowsPrinter, setHwWindowsPrinter] = useState<string>(
    initialHw?.windows_printer_name ?? 'POS-80',
  );
  const [hwArabicCodepage, setHwArabicCodepage] = useState<'cp1256' | 'cp864' | 'utf8'>(
    initialHw?.arabic_codepage ?? 'cp1256',
  );
  const [hwCashDrawer, setHwCashDrawer] = useState<boolean>(
    initialHw?.open_cash_drawer ?? false,
  );
  const [stationProfiles, setStationProfiles] = useState<{
    receipt?: PrintStationProfileDto;
    kitchen?: PrintStationProfileDto;
    bar?: PrintStationProfileDto;
  }>(initialHw?.profiles ?? {});
  const [testStationProfile, setTestStationProfile] = useState<
    'default' | 'receipt' | 'kitchen' | 'bar'
  >('default');
  const [hwSaving, setHwSaving] = useState<boolean>(false);
  const [hwTesting, setHwTesting] = useState<boolean>(false);
  const [hwRetrying, setHwRetrying] = useState<boolean>(false);
  const [printJobs, setPrintJobs] = useState<PrintQueueJobDto[]>([]);

  const loadHardwareAndQueue = useCallback(async (): Promise<void> => {
    try {
      const [hw, jobs] = await Promise.all([
        fetchPrintHardwareConfigApi(branchId, props.activeDeviceId),
        fetchPrintQueueApi(branchId, props.activeDeviceId),
      ]);
      setHwTransportMode(hw.transport_mode);
      setHwPaperWidth(hw.paper_width);
      setHwTcpHost(hw.tcp_host);
      setHwTcpPort(String(hw.tcp_port));
      setHwWindowsPrinter(hw.windows_printer_name);
      setHwArabicCodepage(hw.arabic_codepage ?? 'cp1256');
      setHwCashDrawer(hw.open_cash_drawer);
      if (hw.profiles) {
        setStationProfiles(hw.profiles);
      }
      setPrintJobs(jobs);
    } catch {
      // Non-fatal during initial mount
    }
  }, [branchId, props.activeDeviceId]);

  useEffect(() => {
    void loadHardwareAndQueue();
  }, [loadHardwareAndQueue]);

  const queuedCount = printJobs.filter((j) => j.status === 'queued' || j.status === 'printing').length;
  const failedCount = printJobs.filter((j) => j.status === 'failed').length;

  const handleSaveHardwareConfig = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setHwSaving(true);
    try {
      const portNum = Number.parseInt(hwTcpPort, 10);
      await savePrintHardwareConfigApi({
        branchId,
        deviceId: props.activeDeviceId,
        config: {
          transport_mode: hwTransportMode,
          paper_width: hwPaperWidth,
          tcp_host: hwTcpHost.trim() || '127.0.0.1',
          tcp_port: Number.isFinite(portNum) && portNum > 0 ? portNum : 9100,
          windows_printer_name: hwWindowsPrinter.trim() || 'POS-80',
          arabic_codepage: hwArabicCodepage,
          open_cash_drawer: hwCashDrawer,
          profiles: stationProfiles,
        },
      });
      props.notify('success', tx('تم حفظ إعدادات الطابعة', 'Printer settings saved'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setHwSaving(false);
    }
  };

  const handleHardwareTestPrint = async (): Promise<void> => {
    setHwTesting(true);
    try {
      const result = await testPrintHardwareApi({
        branchId,
        deviceId: props.activeDeviceId,
        paperWidth: hwPaperWidth,
        openCashDrawer: hwCashDrawer,
        ...(testStationProfile !== 'default' ? { profile: testStationProfile } : {}),
      });
      if (result.status === 'failed' && result.error) {
        props.notify('error', result.error);
      } else {
        props.notify(
          'success',
          tx('تم إرسال الطباعة الاختبارية بنجاح', 'Test print dispatched'),
        );
      }
      await loadHardwareAndQueue();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setHwTesting(false);
    }
  };

  const handleRetryFailedPrintJobs = async (): Promise<void> => {
    setHwRetrying(true);
    try {
      const res = await retryFailedPrintJobsApi({
        branchId,
        deviceId: props.activeDeviceId,
      });
      props.notify(
        'info',
        tx(
          `تمت إعادة جدولة ${formatNumber(res.retried_count)} مهمة طباعة`,
          `Requeued ${formatNumber(res.retried_count)} print jobs`,
        ),
      );
      await loadHardwareAndQueue();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setHwRetrying(false);
    }
  };

  useEffect(() => {
    if (!printConfig) return;
    setLhName(printConfig.letterhead.display_name);
    setLhPhone(printConfig.letterhead.phone);
    setLhAddress(printConfig.letterhead.address);
    setLhTaxId(printConfig.letterhead.tax_id);
    setLhFooterNote(printConfig.letterhead.footer_note);
    setLhDeliveryFeeEgp(formatPiastersInput(printConfig.letterhead.default_delivery_fee_piasters ?? 0));
    setLhShowLogo(printConfig.letterhead.show_logo);
    setLhPaper(printConfig.letterhead.default_paper_width);
  }, [printConfig]);

  useEffect(() => {
    if (!selectedTpl || creatingCustom) return;
    setTplNameAr(selectedTpl.name_ar);
    setTplKind(selectedTpl.kind);
    setTplPaper(selectedTpl.paper_width);
    setTplHeader(selectedTpl.header_title_ar);
    setTplReturnHeader(selectedTpl.return_title_ar);
    setTplFooter(selectedTpl.footer_text);
    setTplShowLogo(selectedTpl.show_logo);
    setTplShowPrices(selectedTpl.show_prices);
    setTplShowCustomer(selectedTpl.show_customer);
    setTplShowVat(selectedTpl.show_vat);
  }, [selectedTpl, creatingCustom]);

  const handleSaveLetterhead = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setSavingLh(true);
    try {
      const nextLh: Partial<BranchLetterheadConfig> = {
        display_name: lhName.trim(),
        phone: lhPhone.trim(),
        address: lhAddress.trim(),
        tax_id: lhTaxId.trim(),
        footer_note: lhFooterNote.trim(),
        default_delivery_fee_piasters: Math.max(0, parseEgpToPiasters(lhDeliveryFeeEgp)),
        show_logo: lhShowLogo,
        default_paper_width: lhPaper,
      };
      await callKernelAction({
        action: 'core.printTemplate.save',
        payload: { branch_id: branchId, letterhead: nextLh },
        actorId: props.user.id,
        deviceId: props.activeDeviceId,
      });
      props.notify('success', tx('تم حفظ ترويسة الفرع', 'Branch letterhead saved'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSavingLh(false);
    }
  };

  const handleSaveTemplate = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const targetId = creatingCustom
      ? customId
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '_')
      : selectedTplId;
    if (!targetId) {
      props.notify('error', tx('أدخل معرفاً للقالب الجديد', 'Enter a template ID'));
      return;
    }
    setSavingTpl(true);
    try {
      const templatePayload: Partial<ReceiptTemplateDefinition> & { id: string } = {
        id: targetId,
        name_ar: tplNameAr.trim() || targetId,
        kind: tplKind,
        paper_width: tplPaper,
        header_title_ar: tplHeader.trim() || 'إيصال مبيعات',
        return_title_ar: tplReturnHeader.trim() || 'إشعار مرتجع',
        footer_text: tplFooter.trim() || 'Powered by ©Nex Solutions',
        show_logo: tplShowLogo,
        show_prices: tplShowPrices,
        show_customer: tplShowCustomer,
        show_vat: tplShowVat,
      };
      await callKernelAction({
        action: 'core.printTemplate.save',
        payload: { branch_id: branchId, template: templatePayload },
        actorId: props.user.id,
        deviceId: props.activeDeviceId,
      });
      setCreatingCustom(false);
      setSelectedTplId(targetId);
      setCustomId('');
      props.notify('success', tx('تم حفظ قالب الطباعة', 'Print template saved'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSavingTpl(false);
    }
  };

  const livePreviewConfig = {
    branch_id: branchId,
    letterhead: {
      branch_id: branchId,
      display_name: lhName || props.bootstrap.organization.name,
      logo_url: printConfig?.letterhead.logo_url ?? '/brand/nc-logo-dark.png',
      show_logo: lhShowLogo,
      phone: lhPhone,
      address: lhAddress,
      tax_id: lhTaxId,
      footer_note: lhFooterNote,
      default_paper_width: lhPaper,
    },
    templates: [
      ...templates.filter((item) => item.id !== selectedTplId),
      {
        id: creatingCustom ? customId || 'custom_preview' : selectedTplId,
        name_ar: tplNameAr || 'معاينة',
        kind: tplKind,
        paper_width: tplPaper,
        header_title_ar: tplHeader || 'إيصال مبيعات',
        return_title_ar: tplReturnHeader || 'إشعار مرتجع',
        show_logo: tplShowLogo,
        show_prices: tplShowPrices,
        show_customer: tplShowCustomer,
        show_vat: tplShowVat,
        show_cashier: true,
        footer_text: tplFooter || 'Powered by ©Nex Solutions',
        is_builtin: !creatingCustom,
        is_default: true,
      },
    ],
  };

  const previewJob: PrintJobSpec =
    tplKind === 'daily_close'
      ? {
          templateId: creatingCustom ? customId || 'custom_preview' : selectedTplId,
          paperWidthOverride: tplPaper,
          dailyClose: {
            shift_id: 'shift_preview',
            branch_name: lhName || props.bootstrap.organization.name,
            cashier_name: props.user.name,
            opened_at: new Date(Date.now() - 28_800_000).toISOString(),
            closed_at: new Date().toISOString(),
            opening_float_piasters: 50000,
            orders_count: 34,
            sales_total_piasters: 845000,
            counted_cash_piasters: 520000,
            counted_card_piasters: 210000,
            counted_wallet_piasters: 65000,
            counted_instapay_piasters: 100000,
            expected_cash_piasters: 520000,
            variance_cash_piasters: 0,
          },
        }
      : {
          templateId: creatingCustom ? customId || 'custom_preview' : selectedTplId,
          paperWidthOverride: tplPaper,
          order: SAMPLE_PREVIEW_ORDER,
        };

  return (
    <div className="space-y-5">
      {/* Thermal Printer Hardware Settings */}
      <Card data-printer-hardware="true" className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {tx('إعدادات الطابعة الحرارية', 'Thermal Printer Hardware')}
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              {tx(
                'إعداد منفذ الطباعة أو الشبكة مع طابور إعادة المحاولة الآمن عند انقطاع الطابعة.',
                'Configure network or USB printer with safe retry queue when printer is offline.',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" className="tabular-nums">
              {tx('بالانتظار:', 'Queued:')} {formatNumber(queuedCount)}
            </Badge>
            <Badge tone={failedCount > 0 ? 'warning' : 'success'} className="tabular-nums">
              {tx('فاشلة:', 'Failed:')} {formatNumber(failedCount)}
            </Badge>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSaveHardwareConfig(e)}
          className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('نوع التوصيل', 'Transport Mode')}
            </label>
            <select
              value={hwTransportMode}
              onChange={(e) =>
                setHwTransportMode(e.target.value as PrintHardwareConfigDto['transport_mode'])
              }
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              <option value="browser_preview">{tx('معاينة المتصفح', 'Browser Preview')}</option>
              <option value="tcp_9100">{tx('طابعة شبكة (TCP 9100)', 'Network TCP 9100')}</option>
              <option value="windows_spooler">{tx('طابعة USB (Windows)', 'USB Windows Spooler')}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('مقاس الورق الحراري', 'Paper Width')}
            </label>
            <select
              value={hwPaperWidth}
              onChange={(e) => setHwPaperWidth(e.target.value as '80mm' | '58mm')}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              <option value="80mm">80mm</option>
              <option value="58mm">58mm</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('ترميز العربي', 'Arabic Codepage')}
            </label>
            <select
              value={hwArabicCodepage}
              onChange={(e) => setHwArabicCodepage(e.target.value as 'cp1256' | 'cp864' | 'utf8')}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              <option value="cp1256">Windows-1256 (CP1256)</option>
              <option value="cp864">IBM PC Arabic (CP864)</option>
              <option value="utf8">UTF-8</option>
            </select>
          </div>

          {hwTransportMode === 'tcp_9100' ? (
            <>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('عنوان الطابعة (IP)', 'Printer Host')}
                </label>
                <input
                  type="text"
                  value={hwTcpHost}
                  onChange={(e) => setHwTcpHost(e.target.value)}
                  dir="ltr"
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)] tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('المنفذ', 'Port')}
                </label>
                <input
                  type="number"
                  min="1"
                  max="65535"
                  value={hwTcpPort}
                  onChange={(e) => setHwTcpPort(e.target.value)}
                  dir="ltr"
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)] tabular-nums"
                />
              </div>
            </>
          ) : null}

          {hwTransportMode === 'windows_spooler' ? (
            <div className="sm:col-span-2">
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('اسم طابعة النظام', 'Windows Printer Name')}
              </label>
              <input
                type="text"
                value={hwWindowsPrinter}
                onChange={(e) => setHwWindowsPrinter(e.target.value)}
                dir="ltr"
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
              />
            </div>
          ) : null}

          {hwTransportMode === 'browser_preview' ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-[11px] font-medium text-[var(--tone-warning-ink)] sm:col-span-2 lg:col-span-4">
              {tx(
                'وضع معاينة المتصفح للعرض فقط ولا يعلّم مهام الطابعة الحرارية كمطبوعة فعلياً.',
                'Browser preview mode displays only and does not mark hardware print jobs as printed.',
              )}
            </div>
          ) : null}

          <div className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 sm:col-span-2 lg:col-span-4">
            <div className="mb-2 text-xs font-bold text-[var(--ink-primary)]">
              {tx('توجيه الطابعات المزدوجة حسب المحطة', 'Multi-Station Printer Profiles')}
            </div>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {(['receipt', 'kitchen', 'bar'] as const).map((stationKey) => {
                const profile = stationProfiles[stationKey] ?? {
                  enabled: false,
                  transport_mode: hwTransportMode,
                  paper_width: hwPaperWidth,
                  tcp_host: hwTcpHost,
                  tcp_port: 9100,
                  windows_printer_name: stationKey === 'receipt' ? 'POS-80' : `${stationKey}-printer`,
                  arabic_codepage: hwArabicCodepage,
                };
                const label =
                  stationKey === 'receipt'
                    ? tx('إيصال الكاشير', 'Receipt')
                    : stationKey === 'kitchen'
                      ? tx('طابعة المطبخ', 'Kitchen')
                      : tx('طابعة البار', 'Bar');
                return (
                  <div
                    key={stationKey}
                    className="space-y-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-2.5"
                  >
                    <label className="flex cursor-pointer items-center justify-between text-xs font-bold text-[var(--ink-primary)]">
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        checked={profile.enabled}
                        onChange={(e) =>
                          setStationProfiles((prev) => ({
                            ...prev,
                            [stationKey]: { ...profile, enabled: e.target.checked },
                          }))
                        }
                      />
                    </label>
                    <select
                      value={profile.transport_mode}
                      onChange={(e) =>
                        setStationProfiles((prev) => ({
                          ...prev,
                          [stationKey]: {
                            ...profile,
                            transport_mode: e.target.value as PrintStationProfileDto['transport_mode'],
                          },
                        }))
                      }
                      className="h-8 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-[11px]"
                    >
                      <option value="browser_preview">{tx('معاينة', 'Preview')}</option>
                      <option value="tcp_9100">TCP 9100</option>
                      <option value="windows_spooler">Windows USB</option>
                    </select>
                    <input
                      type="text"
                      value={
                        profile.transport_mode === 'tcp_9100'
                          ? profile.tcp_host
                          : profile.windows_printer_name
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        setStationProfiles((prev) => ({
                          ...prev,
                          [stationKey]:
                            profile.transport_mode === 'tcp_9100'
                              ? { ...profile, tcp_host: val }
                              : { ...profile, windows_printer_name: val },
                        }));
                      }}
                      dir="ltr"
                      placeholder={profile.transport_mode === 'tcp_9100' ? '192.168.1.51' : 'Kitchen-POS'}
                      className="h-8 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-[11px]"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 sm:col-span-2 lg:col-span-4">
            <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={hwCashDrawer}
                onChange={(e) => setHwCashDrawer(e.target.checked)}
                className="rounded border-[var(--outline-strong)]"
              />
              <span>{tx('فتح درج النقدية تلقائياً', 'Open Cash Drawer')}</span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={hwRetrying}
                disabled={hwRetrying || failedCount === 0}
                onClick={() => void handleRetryFailedPrintJobs()}
                icon={<RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />}
              >
                {t('retryBtn')}
              </Button>
              <select
                aria-label={tx('محطة الاختبار', 'Test Station')}
                value={testStationProfile}
                onChange={(e) =>
                  setTestStationProfile(
                    e.target.value as 'default' | 'receipt' | 'kitchen' | 'bar',
                  )
                }
                className="h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs text-[var(--ink-primary)]"
              >
                <option value="default">{tx('الافتراضية', 'Default')}</option>
                <option value="receipt">{tx('الكاشير', 'Receipt')}</option>
                <option value="kitchen">{tx('المطبخ', 'Kitchen')}</option>
                <option value="bar">{tx('البار', 'Bar')}</option>
              </select>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={hwTesting}
                disabled={hwTesting}
                onClick={() => void handleHardwareTestPrint()}
                icon={<Printer className="h-3.5 w-3.5" strokeWidth={1.5} />}
              >
                {t('testPrintBtn')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void loadHardwareAndQueue()}
                icon={<RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />}
              >
                {t('refresh')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={hwSaving}
                disabled={hwSaving}
                icon={<Save className="h-3.5 w-3.5" strokeWidth={1.5} />}
              >
                {tx('حفظ الإعدادات', 'Save')}
              </Button>
            </div>
          </div>
        </form>
      </Card>

      {/* Branch Letterhead Form */}
      <Card className="p-5">
        <h3 className="mb-3 text-sm font-bold text-[var(--ink-primary)]">
          {t('settingsLetterhead')}
        </h3>
        <form onSubmit={(e) => void handleSaveLetterhead(e)} className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم الترويسة', 'Header Name')}
            </label>
            <input
              type="text"
              value={lhName}
              onChange={(e) => setLhName(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('هاتف الفرع', 'Branch Phone')}
            </label>
            <input
              type="text"
              value={lhPhone}
              onChange={(e) => setLhPhone(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('العنوان', 'Address')}
            </label>
            <input
              type="text"
              value={lhAddress}
              onChange={(e) => setLhAddress(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الرقم الضريبي', 'Tax ID')}
            </label>
            <input
              type="text"
              value={lhTaxId}
              onChange={(e) => setLhTaxId(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('مقاس الورق الافتراضي', 'Default Paper')}
            </label>
            <select
              value={lhPaper}
              onChange={(e) => setLhPaper(e.target.value as PrintPaperWidth)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              <option value="80mm">80mm</option>
              <option value="58mm">58mm</option>
              <option value="A4">A4</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('رسالة ختامية', 'Footer Note')}
            </label>
            <input
              type="text"
              value={lhFooterNote}
              onChange={(e) => setLhFooterNote(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('رسوم التوصيل الافتراضية (ج.م)', 'Default Delivery Fee (EGP)')}
            </label>
            <input
              type="number"
              min="0"
              step="1"
              value={lhDeliveryFeeEgp}
              onChange={(e) => setLhDeliveryFeeEgp(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div className="flex items-center justify-between sm:col-span-2 lg:col-span-3 pt-1">
            <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={lhShowLogo}
                onChange={(e) => setLhShowLogo(e.target.checked)}
                className="rounded border-[var(--outline-strong)]"
              />
              <span>{tx('إظهار اللوجو في الترويسة', 'Show Logo')}</span>
            </label>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={savingLh}
              loading={savingLh}
              icon={<Save className="h-3.5 w-3.5" />}
            >
              {t('saveChanges')}
            </Button>
          </div>
        </form>
      </Card>

      {/* Template Editor + Live Print Preview */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="space-y-4 p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {t('settingsTemplates')}
            </h3>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setCreatingCustom(true);
                setCustomId(`custom_${Date.now().toString().slice(-4)}`);
                setTplNameAr('قالب مخصص جديد');
              }}
              icon={<Plus className="h-3.5 w-3.5" />}
            >
              {t('settingsAddTemplate')}
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setCreatingCustom(false);
                  setSelectedTplId(tpl.id);
                }}
                className={`flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-semibold transition-colors ${
                  !creatingCustom && selectedTplId === tpl.id
                    ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                    : 'border-[var(--outline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span>{tpl.name_ar}</span>
                <Badge tone="neutral">{tpl.paper_width}</Badge>
              </button>
            ))}
          </div>

          <form onSubmit={(e) => void handleSaveTemplate(e)} className="grid gap-3 text-xs sm:grid-cols-2">
            {creatingCustom ? (
              <div className="sm:col-span-2">
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('معرف القالب', 'Template Key')}
                </label>
                <input
                  type="text"
                  value={customId}
                  onChange={(e) => setCustomId(e.target.value)}
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 font-mono text-xs text-[var(--ink-primary)]"
                  required
                />
              </div>
            ) : null}

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('اسم القالب', 'Template Name')}
              </label>
              <input
                type="text"
                value={tplNameAr}
                onChange={(e) => setTplNameAr(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('مقاس الورق', 'Paper Size')}
              </label>
              <select
                value={tplPaper}
                onChange={(e) => setTplPaper(e.target.value as PrintPaperWidth)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
              >
                <option value="80mm">80mm</option>
                <option value="58mm">58mm</option>
                <option value="A4">A4</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('عنوان الإيصال', 'Header Title')}
              </label>
              <input
                type="text"
                value={tplHeader}
                onChange={(e) => setTplHeader(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('عنوان المرتجع', 'Return Title')}
              </label>
              <input
                type="text"
                value={tplReturnHeader}
                onChange={(e) => setTplReturnHeader(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('تذييل الطباعة', 'Footer Text')}
              </label>
              <input
                type="text"
                value={tplFooter}
                onChange={(e) => setTplFooter(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
              />
            </div>

            <div className="flex flex-wrap gap-4 sm:col-span-2">
              <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={tplShowLogo} onChange={(e) => setTplShowLogo(e.target.checked)} />
                <span>{tx('اللوجو', 'Logo')}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={tplShowPrices} onChange={(e) => setTplShowPrices(e.target.checked)} />
                <span>{tx('الأسعار', 'Prices')}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={tplShowCustomer} onChange={(e) => setTplShowCustomer(e.target.checked)} />
                <span>{tx('بيانات العميل', 'Customer')}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={tplShowVat} onChange={(e) => setTplShowVat(e.target.checked)} />
                <span>{tx('الضريبة', 'VAT')}</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 sm:col-span-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setTestPrintJob(previewJob)}
                icon={<Printer className="h-3.5 w-3.5" />}
              >
                {t('settingsPrintPreview')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={savingTpl}
                loading={savingTpl}
                icon={<Save className="h-3.5 w-3.5" />}
              >
                {t('save')}
              </Button>
            </div>
          </form>
        </Card>

        {/* Live Receipt Preview */}
        <Card className="flex flex-col items-center justify-start bg-[var(--surface-subtle)] p-5 lg:col-span-5">
          <div className="mb-3 text-xs font-semibold text-[var(--ink-muted)]">
            {tx('معاينة الطباعة الحية', 'Live Print Preview')} ({tplPaper})
          </div>
          <div className="w-full overflow-x-auto">
            <ReceiptPreviewSurface
              printConfig={livePreviewConfig}
              job={previewJob}
              previewMode
            />
          </div>
        </Card>
      </div>

      <PrintPortal
        job={testPrintJob}
        printConfig={livePreviewConfig}
        onComplete={() => setTestPrintJob(null)}
      />
    </div>
  );
}
