import crypto from 'node:crypto';
import {
  CUSTOM_REPORT_DATASETS,
  validateCustomReportBlueprint,
  type CustomReportBlueprint,
  type CustomReportDatasetId,
  type CustomReportStore,
  type PluginEntitlementProvider,
} from '@nexcore/plugin-harness';

export interface ReportDesignProposalRequest {
  prompt?: string;
  id?: string;
  title_ar?: string;
  title_en?: string;
  description_ar?: string;
  description_en?: string;
  dataset?: CustomReportDatasetId;
  columns?: string[];
  filter_keys?: string[];
  group_by?: string | null;
  sort_by?: string | null;
  sort_dir?: 'asc' | 'desc';
  allowed_roles?: ('owner' | 'accountant' | 'manager')[];
  limit?: number;
}

export interface ReportDesignProposalCard {
  blueprint: CustomReportBlueprint;
  summary_ar: string;
  summary_en: string;
  available_datasets: Array<{
    id: CustomReportDatasetId;
    title_ar: string;
    title_en: string;
    required_plugins: readonly string[];
  }>;
}

export interface SaveCustomReportOptions {
  blueprint: unknown;
  branchId: string;
  actorId: string;
  developerPin?: string;
  allowTestBypass?: boolean;
}

export interface DeleteCustomReportOptions {
  reportId: string;
  branchId: string;
  actorId: string;
  developerPin?: string;
  allowTestBypass?: boolean;
}

function inferDatasetFromPrompt(prompt: string): {
  dataset: CustomReportDatasetId;
  groupBy: string | null;
  sortBy: string | null;
  titleAr: string;
  titleEn: string;
} {
  const lower = prompt.toLowerCase();
  if (/(مصروف|expense|صرف)/i.test(lower)) {
    return {
      dataset: 'expenses',
      groupBy: 'category_name',
      sortBy: 'amount_piasters',
      titleAr: 'تقرير المصروفات حسب البند',
      titleEn: 'Expenses by Category',
    };
  }
  if (/(مشتريات|مورد|supplier|purchase)/i.test(lower)) {
    return {
      dataset: 'purchases',
      groupBy: 'supplier_name',
      sortBy: 'total_piasters',
      titleAr: 'تحليل المشتريات والموردين',
      titleEn: 'Purchases by Supplier',
    };
  }
  if (/(مخزون|مخزن|stock|inventory|حركة|جرد)/i.test(lower)) {
    return {
      dataset: 'stock_movements',
      groupBy: 'item_name',
      sortBy: 'cost_piasters_total',
      titleAr: 'حركات المخزون حسب الصنف',
      titleEn: 'Stock Movements by Item',
    };
  }
  if (/(قيد|قيود|أستاذ|حساب|ledger|journal)/i.test(lower)) {
    return {
      dataset: 'gl_lines',
      groupBy: 'account_name',
      sortBy: 'debit_piasters',
      titleAr: 'ملخص حركات الحسابات',
      titleEn: 'GL Activity by Account',
    };
  }
  if (/(وردية|ورديات|shift|عجز)/i.test(lower)) {
    return {
      dataset: 'shifts',
      groupBy: null,
      sortBy: 'entry_date',
      titleAr: 'تقرير متابعة الورديات',
      titleEn: 'Shift Audit Report',
    };
  }
  if (/(عميل|عملاء|customer|vip)/i.test(lower)) {
    return {
      dataset: 'customers',
      groupBy: null,
      sortBy: 'total_spent_piasters',
      titleAr: 'تقرير نشاط العملاء',
      titleEn: 'Customer Activity Report',
    };
  }
  if (/(دفع|فيزا|نقدي|انستاباي|payment|cash|card|register)/i.test(lower)) {
    return {
      dataset: 'orders_payments',
      groupBy: 'payment_method',
      sortBy: 'amount_piasters',
      titleAr: 'تقرير التحصيل حسب وسيلة الدفع',
      titleEn: 'Collections by Payment Method',
    };
  }

  return {
    dataset: 'sales_items',
    groupBy: 'item_name',
    sortBy: 'gross_profit_piasters',
    titleAr: 'تقرير ربحية ومبيعات الأصناف المخصص',
    titleEn: 'Custom Item Sales & Profit',
  };
}

export class NexPilotReportCreator {
  private readonly store: CustomReportStore;
  private readonly entitlementProvider: PluginEntitlementProvider;

  public constructor(options: {
    store: CustomReportStore;
    entitlementProvider: PluginEntitlementProvider;
  }) {
    this.store = options.store;
    this.entitlementProvider = options.entitlementProvider;
  }

  public getStore(): CustomReportStore {
    return this.store;
  }

  public designBlueprintProposal(req: ReportDesignProposalRequest): ReportDesignProposalCard {
    const prompt = (req.prompt ?? '').trim();
    const inferred = inferDatasetFromPrompt(prompt);
    const datasetId = req.dataset ?? inferred.dataset;
    const datasetDef = CUSTOM_REPORT_DATASETS[datasetId];

    const candidate = {
      id: req.id ?? `rep_${crypto.randomUUID().slice(0, 8)}`,
      title_ar: req.title_ar?.trim() || (prompt ? prompt.slice(0, 48) : inferred.titleAr),
      title_en: req.title_en?.trim() || inferred.titleEn,
      description_ar:
        req.description_ar?.trim() ||
        (prompt ? `تقرير ديناميكي: ${prompt}` : datasetDef.title_ar),
      description_en:
        req.description_en?.trim() || `Dynamic report on ${datasetDef.title_en}`,
      dataset: datasetId,
      required_plugins: [...datasetDef.required_plugins],
      allowed_roles: req.allowed_roles ?? ['owner', 'accountant', 'manager'],
      columns:
        req.columns && req.columns.length > 0
          ? req.columns
          : datasetDef.columns.map((c) => c.key),
      filter_keys:
        req.filter_keys && req.filter_keys.length > 0
          ? req.filter_keys
          : [...datasetDef.supported_filters],
      group_by:
        req.group_by !== undefined
          ? req.group_by
          : req.dataset
            ? null
            : inferred.groupBy,
      sort_by:
        req.sort_by !== undefined
          ? req.sort_by
          : inferred.sortBy,
      sort_dir: req.sort_dir ?? 'desc',
      limit: req.limit ?? 200,
    };

    const blueprint = validateCustomReportBlueprint(candidate);
    return {
      blueprint,
      summary_ar: `تم تجهيز تقرير "${blueprint.title_ar}" بالفلاتر الديناميكية (${blueprint.filter_keys.length} فلتر) — الحفظ النهائي يتطلب رقم PIN المطور.`,
      summary_en: `Prepared dynamic report "${blueprint.title_en}" with ${blueprint.filter_keys.length} filters — saving requires Developer PIN.`,
      available_datasets: Object.values(CUSTOM_REPORT_DATASETS).map((ds) => ({
        id: ds.id,
        title_ar: ds.title_ar,
        title_en: ds.title_en,
        required_plugins: ds.required_plugins,
      })),
    };
  }

  public async saveReportWithDeveloperPin(
    options: SaveCustomReportOptions,
  ): Promise<CustomReportBlueprint> {
    const entitlement = await this.entitlementProvider.verifyEntitlement({
      branchId: options.branchId,
      pluginId: 'nexreports.custom.save',
      developerPin: options.developerPin,
      actorId: options.actorId,
      allowTestBypass: options.allowTestBypass,
    });
    if (!entitlement.allowed) {
      throw new Error(entitlement.reason || 'DEVELOPER_PIN_REQUIRED');
    }
    return this.store.save(options.blueprint, options.actorId);
  }

  public async deleteReportWithDeveloperPin(
    options: DeleteCustomReportOptions,
  ): Promise<boolean> {
    const entitlement = await this.entitlementProvider.verifyEntitlement({
      branchId: options.branchId,
      pluginId: 'nexreports.custom.delete',
      developerPin: options.developerPin,
      actorId: options.actorId,
      allowTestBypass: options.allowTestBypass,
    });
    if (!entitlement.allowed) {
      throw new Error(entitlement.reason || 'DEVELOPER_PIN_REQUIRED');
    }
    return this.store.delete(options.reportId);
  }
}
