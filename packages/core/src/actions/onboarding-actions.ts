import { defineAction } from '../define-action.js';
import {
  executeOnboardingImport,
  generateOnboardingTemplateXlsx,
  parseOnboardingWorkbook,
  previewOnboardingImport,
  type OnboardingDataset,
  type OnboardingImportResult,
  type OnboardingPreviewResult,
} from '../onboarding/excel-importer.js';

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, field: string, actionName: string): string {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`${actionName}.${field} must be a non-empty string`);
  }
  return val.trim();
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') throw new Error(`${field} must be a string`);
  const t = val.trim();
  return t === '' ? undefined : t;
}

const MAX_WORKBOOK_BYTES = 1024 * 1024; // 1 MB decoded workbook ceiling

function resolveDatasetFromInput(input: {
  base64_xlsx?: string;
  dataset?: OnboardingDataset;
}): OnboardingDataset {
  if (input.base64_xlsx) {
    const cleanB64 = input.base64_xlsx.replace(/^data:[^;]+;base64,/i, '').trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0 || buf.length > MAX_WORKBOOK_BYTES) {
      throw new Error('INVALID_WORKBOOK_SIZE: حجم ملف الإكسل يجب ألا يتجاوز 1 ميجابايت');
    }
    return parseOnboardingWorkbook(buf);
  }
  if (input.dataset) {
    return input.dataset;
  }
  throw new Error('MISSING_IMPORT_SOURCE: يرجى اختيار ملف Excel (.xlsx) أو تمرير بيانات الاستيراد');
}

function parseDatasetArg(raw: unknown): OnboardingDataset | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('dataset must be an object');
  }
  const rec = raw as Record<string, unknown>;
  const arr = <T>(k: string): T[] => (Array.isArray(rec[k]) ? (rec[k] as T[]) : []);
  return {
    categories: arr('categories'),
    raw_ingredients: arr('raw_ingredients'),
    items: arr('items'),
    modifiers: arr('modifiers'),
    recipes: arr('recipes'),
    tables: arr('tables'),
    customers: arr('customers'),
    suppliers: arr('suppliers'),
    opening_stock: arr('opening_stock'),
    opening_cash: arr('opening_cash'),
    accounts: arr('accounts'),
    custody_wallets: arr('custody_wallets'),
    revenue_sources: arr('revenue_sources'),
    fixed_assets: arr('fixed_assets'),
    supplier_opening_balances: arr('supplier_opening_balances'),
  };
}

export interface OnboardingTemplateOutput {
  filename: string;
  mime_type: string;
  base64_xlsx: string;
  sheets: string[];
}

export const coreOnboardingTemplateAction = defineAction<
  Record<string, never>,
  OnboardingTemplateOutput
>({
  name: 'core.onboarding.template',
  module: 'core',
  permissionCode: 'core.branch.manage',
  description: 'Generates an offline ready-to-fill Excel (.xlsx) workbook template for onboarding business data.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  useTransaction: false,
  entityType: 'onboarding',
  validate: () => ({}),
  getEntityId: () => 'onboarding_template_xlsx',
  handler: () => {
    const buf = generateOnboardingTemplateXlsx();
    return {
      filename: 'NexCore-Data-Import-Template.xlsx',
      mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      base64_xlsx: buf.toString('base64'),
      sheets: [
        'الفئات',
        'الخامات',
        'الأصناف',
        'التعديلات',
        'الوصفات',
        'الطاولات',
        'العملاء',
        'الموردين',
        'الأرصدة_الافتتاحية',
        'الحسابات',
        'الخزائن_والعهد',
        'مصادر_الإيراد',
        'الأصول_الثابتة',
        'أرصدة_الموردين',
      ],
    };
  },
});

export interface OnboardingPreviewInput {
  branch_id: string;
  warehouse_id?: string;
  base64_xlsx?: string;
  dataset?: OnboardingDataset;
}

export const coreOnboardingPreviewAction = defineAction<
  OnboardingPreviewInput,
  OnboardingPreviewResult
>({
  name: 'core.onboarding.preview',
  module: 'core',
  permissionCode: 'core.org.manage',
  description: 'Parses an Excel workbook or dataset and returns an idempotent Dry-Run preview with zero DB writes.',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      warehouse_id: { type: 'string' },
      base64_xlsx: { type: 'string' },
      dataset: { type: 'object' },
    },
    required: ['branch_id'],
    additionalProperties: false,
  },
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  useTransaction: false,
  entityType: 'onboarding',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.onboarding.preview');
    const base64Xlsx = optionalString(obj, 'base64_xlsx');
    const dataset = parseDatasetArg(obj['dataset']);
    if (!base64Xlsx && !dataset) {
      throw new Error('core.onboarding.preview requires base64_xlsx or dataset');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'core.onboarding.preview'),
      warehouse_id: optionalString(obj, 'warehouse_id'),
      base64_xlsx: base64Xlsx,
      dataset,
    };
  },
  getEntityId: (input) => `onboarding_preview:${input.branch_id}`,
  handler: (ctx, input) => {
    const dataset = resolveDatasetFromInput(input);
    return previewOnboardingImport(ctx.db, input.branch_id, dataset, input.warehouse_id);
  },
});

export interface OnboardingImportInput {
  branch_id: string;
  warehouse_id?: string;
  base64_xlsx?: string;
  dataset?: OnboardingDataset;
  owner_pin?: string;
  as_of_date?: string;
}

export const coreOnboardingImportAction = defineAction<
  OnboardingImportInput,
  OnboardingImportResult
>({
  name: 'core.onboarding.import',
  module: 'core',
  permissionCode: 'core.org.manage',
  description:
    'Owner-only idempotent Excel/dataset importer orchestrated exclusively through official defineAction handlers.',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      warehouse_id: { type: 'string' },
      base64_xlsx: { type: 'string' },
      dataset: { type: 'object' },
      owner_pin: { type: 'string' },
      as_of_date: { type: 'string' },
    },
    required: ['branch_id'],
    additionalProperties: false,
  },
  supportsIdempotency: true,
  supportsDryRun: false,
  isWrite: true,
  useTransaction: false,
  entityType: 'onboarding',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.onboarding.import');
    const base64Xlsx = optionalString(obj, 'base64_xlsx');
    const dataset = parseDatasetArg(obj['dataset']);
    if (!base64Xlsx && !dataset) {
      throw new Error('core.onboarding.import requires base64_xlsx or dataset');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'core.onboarding.import'),
      warehouse_id: optionalString(obj, 'warehouse_id'),
      base64_xlsx: base64Xlsx,
      dataset,
      owner_pin: optionalString(obj, 'owner_pin'),
      as_of_date: optionalString(obj, 'as_of_date'),
    };
  },
  getEntityId: (input) => `onboarding_import:${input.branch_id}`,
  handler: (ctx, input) => {
    if (!ctx.actorId) {
      throw new Error('OWNER_ONLY_IMPORT: يلزم تسجيل الدخول بحساب المالك');
    }
    const dataset = resolveDatasetFromInput(input);
    return executeOnboardingImport({
      db: ctx.db,
      branchId: input.branch_id,
      warehouseId: input.warehouse_id,
      dataset,
      actorId: ctx.actorId,
      deviceId: ctx.deviceId ?? 'device_srv_br1',
      ownerPin: input.owner_pin,
      asOfDate: input.as_of_date,
    });
  },
});
