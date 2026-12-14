import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { assertPathWithinAllowedRoots } from '@nexcore/core';
import { isV26SchemaApplied } from '@nexcore/database';
import type { NexCorePluginHarness } from './plugin-registry.js';
import type {
  CustomReportAggregation,
  CustomReportBlueprint,
  CustomReportDatasetId,
  ReportCatalogEntry,
  ReportColumnDescriptor,
  ReportExecutionResult,
  ReportFilterFieldDescriptor,
  ReportKpiCard,
  ReportValueFormat,
} from './types.js';

export interface DatasetColumnSpec {
  key: string;
  label_ar: string;
  label_en: string;
  format: ReportValueFormat;
  numeric?: boolean;
}

export interface DatasetDefinition {
  id: CustomReportDatasetId;
  title_ar: string;
  title_en: string;
  required_plugins: readonly string[];
  columns: readonly DatasetColumnSpec[];
  supported_filters: readonly string[];
}

export const CUSTOM_REPORT_DATASETS: Readonly<Record<CustomReportDatasetId, DatasetDefinition>> = {
  sales_items: {
    id: 'sales_items',
    title_ar: 'تفاصيل مبيعات الأصناف',
    title_en: 'Item Sales Lines',
    required_plugins: ['nexcore.plugin.nexcash', 'nexcore.plugin.nexbooks'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'category_id', 'item_id', 'order_type', 'search'],
    columns: [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', format: 'text' },
      { key: 'branch_name', label_ar: 'اسم الفرع', label_en: 'Branch Name', format: 'text' },
      { key: 'order_number', label_ar: 'رقم الفاتورة', label_en: 'Order #', format: 'text' },
      { key: 'order_type', label_ar: 'النوع', label_en: 'Channel', format: 'text' },
      { key: 'category_name', label_ar: 'القسم', label_en: 'Category', format: 'text' },
      { key: 'item_sku', label_ar: 'الكود', label_en: 'SKU', format: 'text' },
      { key: 'item_name', label_ar: 'الصنف', label_en: 'Item', format: 'text' },
      { key: 'quantity', label_ar: 'الكمية', label_en: 'Qty', format: 'integer', numeric: true },
      { key: 'net_revenue_piasters', label_ar: 'صافي المبيعات', label_en: 'Net Sales', format: 'currency_piasters', numeric: true },
      { key: 'cogs_piasters', label_ar: 'التكلفة', label_en: 'COGS', format: 'currency_piasters', numeric: true },
      { key: 'gross_profit_piasters', label_ar: 'الربح', label_en: 'Profit', format: 'currency_piasters', numeric: true },
    ],
  },
  orders_payments: {
    id: 'orders_payments',
    title_ar: 'الفواتير وطرق الدفع',
    title_en: 'Orders & Payments',
    required_plugins: ['nexcore.plugin.nexcash'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'payment_method', 'order_type', 'user_id', 'status', 'search'],
    columns: [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', format: 'text' },
      { key: 'branch_name', label_ar: 'اسم الفرع', label_en: 'Branch Name', format: 'text' },
      { key: 'order_number', label_ar: 'رقم الفاتورة', label_en: 'Order #', format: 'text' },
      { key: 'order_type', label_ar: 'القناة', label_en: 'Channel', format: 'text' },
      { key: 'payment_method', label_ar: 'وسيلة الدفع', label_en: 'Payment', format: 'text' },
      { key: 'cashier_name', label_ar: 'الكاشير', label_en: 'Cashier', format: 'text' },
      { key: 'status', label_ar: 'الحالة', label_en: 'Status', format: 'text' },
      { key: 'amount_piasters', label_ar: 'المبلغ', label_en: 'Amount', format: 'currency_piasters', numeric: true },
    ],
  },
  gl_lines: {
    id: 'gl_lines',
    title_ar: 'سطور القيود المحاسبية',
    title_en: 'General Ledger Lines',
    required_plugins: ['nexcore.plugin.nexbooks'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'account_code', 'party_type', 'search'],
    columns: [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', format: 'text' },
      { key: 'entry_number', label_ar: 'رقم القيد', label_en: 'Journal #', format: 'text' },
      { key: 'account_code', label_ar: 'كود الحساب', label_en: 'Account Code', format: 'text' },
      { key: 'account_name', label_ar: 'الحساب', label_en: 'Account', format: 'text' },
      { key: 'reference_type', label_ar: 'المصدر', label_en: 'Source', format: 'text' },
      { key: 'description', label_ar: 'البيان', label_en: 'Description', format: 'text' },
      { key: 'debit_piasters', label_ar: 'مدين', label_en: 'Debit', format: 'currency_piasters', numeric: true },
      { key: 'credit_piasters', label_ar: 'دائن', label_en: 'Credit', format: 'currency_piasters', numeric: true },
    ],
  },
  stock_movements: {
    id: 'stock_movements',
    title_ar: 'حركات المخزون',
    title_en: 'Stock Movements',
    required_plugins: ['nexcore.plugin.nexstock'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'warehouse_id', 'category_id', 'item_id', 'movement_type', 'search'],
    columns: [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', format: 'text' },
      { key: 'warehouse_name', label_ar: 'المخزن', label_en: 'Warehouse', format: 'text' },
      { key: 'item_sku', label_ar: 'الكود', label_en: 'SKU', format: 'text' },
      { key: 'item_name', label_ar: 'الصنف', label_en: 'Item', format: 'text' },
      { key: 'movement_type', label_ar: 'نوع الحركة', label_en: 'Type', format: 'text' },
      { key: 'quantity_delta_base_units', label_ar: 'الكمية', label_en: 'Qty Delta', format: 'integer', numeric: true },
      { key: 'cost_piasters_total', label_ar: 'التكلفة', label_en: 'Cost', format: 'currency_piasters', numeric: true },
    ],
  },
  purchases: {
    id: 'purchases',
    title_ar: 'فواتير المشتريات',
    title_en: 'Supplier Purchases',
    required_plugins: ['nexcore.plugin.nexstock'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'party_id', 'status', 'search'],
    columns: [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', format: 'text' },
      { key: 'invoice_number', label_ar: 'رقم الفاتورة', label_en: 'Invoice #', format: 'text' },
      { key: 'supplier_name', label_ar: 'المورد', label_en: 'Supplier', format: 'text' },
      { key: 'status', label_ar: 'الحالة', label_en: 'Status', format: 'text' },
      { key: 'subtotal_piasters', label_ar: 'الصافي', label_en: 'Subtotal', format: 'currency_piasters', numeric: true },
      { key: 'vat_piasters', label_ar: 'الضريبة', label_en: 'VAT', format: 'currency_piasters', numeric: true },
      { key: 'total_piasters', label_ar: 'الإجمالي', label_en: 'Total', format: 'currency_piasters', numeric: true },
      { key: 'outstanding_piasters', label_ar: 'المتبقي', label_en: 'Outstanding', format: 'currency_piasters', numeric: true },
    ],
  },
  expenses: {
    id: 'expenses',
    title_ar: 'المصروفات التشغيلية',
    title_en: 'Operating Expenses',
    required_plugins: ['nexcore.plugin.nexbooks'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'category_id', 'search'],
    columns: [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', format: 'text' },
      { key: 'category_name', label_ar: 'بند المصروف', label_en: 'Category', format: 'text' },
      { key: 'paid_from_account_role', label_ar: 'جهة الصرف', label_en: 'Paid From', format: 'text' },
      { key: 'notes', label_ar: 'ملاحظات', label_en: 'Notes', format: 'text' },
      { key: 'amount_piasters', label_ar: 'المبلغ', label_en: 'Amount', format: 'currency_piasters', numeric: true },
    ],
  },
  shifts: {
    id: 'shifts',
    title_ar: 'سجل الورديات',
    title_en: 'POS Shifts',
    required_plugins: ['nexcore.plugin.nexcash'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'user_id', 'status'],
    columns: [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', format: 'text' },
      { key: 'cashier_name', label_ar: 'الكاشير', label_en: 'Cashier', format: 'text' },
      { key: 'status', label_ar: 'الحالة', label_en: 'Status', format: 'text' },
      { key: 'opening_float_piasters', label_ar: 'رصيد الافتتاح', label_en: 'Opening Float', format: 'currency_piasters', numeric: true },
      { key: 'counted_cash_piasters', label_ar: 'النقدي المعدود', label_en: 'Counted Cash', format: 'currency_piasters', numeric: true },
      { key: 'variance_cash_piasters', label_ar: 'الفرق', label_en: 'Variance', format: 'currency_piasters', numeric: true },
    ],
  },
  customers: {
    id: 'customers',
    title_ar: 'مبيعات العملاء',
    title_en: 'Customer Activity',
    required_plugins: ['nexcore.plugin.nexcrm'],
    supported_filters: ['from_date', 'to_date', 'branch_id', 'search'],
    columns: [
      { key: 'customer_id', label_ar: 'كود العميل', label_en: 'Customer ID', format: 'text' },
      { key: 'customer_name', label_ar: 'العميل', label_en: 'Customer', format: 'text' },
      { key: 'phone_display', label_ar: 'الموبايل', label_en: 'Phone', format: 'text' },
      { key: 'order_count', label_ar: 'عدد الفواتير', label_en: 'Orders', format: 'integer', numeric: true },
      { key: 'total_spent_piasters', label_ar: 'إجمالي المشتريات', label_en: 'Total Spent', format: 'currency_piasters', numeric: true },
    ],
  },
};

export const COMMON_FILTER_SPECS: Readonly<Record<string, ReportFilterFieldDescriptor>> = {
  from_date: { key: 'from_date', label_ar: 'من تاريخ', label_en: 'From Date', type: 'date' },
  to_date: { key: 'to_date', label_ar: 'إلى تاريخ', label_en: 'To Date', type: 'date' },
  as_of_date: { key: 'as_of_date', label_ar: 'حتى تاريخ', label_en: 'As Of Date', type: 'date' },
  branch_id: { key: 'branch_id', label_ar: 'الفرع', label_en: 'Branch', type: 'select' },
  account_id: { key: 'account_id', label_ar: 'الحساب', label_en: 'Account', type: 'select' },
  account_code: { key: 'account_code', label_ar: 'كود الحساب', label_en: 'Account Code', type: 'text' },
  warehouse_id: { key: 'warehouse_id', label_ar: 'المخزن', label_en: 'Warehouse', type: 'select' },
  category_id: { key: 'category_id', label_ar: 'القسم', label_en: 'Category', type: 'select' },
  item_id: { key: 'item_id', label_ar: 'الصنف', label_en: 'Item', type: 'select' },
  party_type: {
    key: 'party_type',
    label_ar: 'نوع الطرف',
    label_en: 'Party Type',
    type: 'select',
    options: [
      { value: 'all', label_ar: 'الكل', label_en: 'All' },
      { value: 'supplier', label_ar: 'مورد', label_en: 'Supplier' },
      { value: 'customer', label_ar: 'عميل', label_en: 'Customer' },
      { value: 'courier', label_ar: 'مندوب توصيل', label_en: 'Courier' },
      { value: 'aggregator', label_ar: 'منصة توصيل', label_en: 'Aggregator' },
    ],
  },
  party_id: { key: 'party_id', label_ar: 'الطرف', label_en: 'Party', type: 'text' },
  payment_method: {
    key: 'payment_method',
    label_ar: 'وسيلة الدفع',
    label_en: 'Payment Method',
    type: 'select',
    options: [
      { value: '', label_ar: 'الكل', label_en: 'All' },
      { value: 'cash', label_ar: 'نقدي', label_en: 'Cash' },
      { value: 'card', label_ar: 'فيزا', label_en: 'Card' },
      { value: 'wallet', label_ar: 'محفظة', label_en: 'Wallet' },
      { value: 'instapay', label_ar: 'إنستاباي', label_en: 'InstaPay' },
      { value: 'cod', label_ar: 'دفع عند الاستلام', label_en: 'COD' },
      { value: 'aggregator_app', label_ar: 'تطبيقات التوصيل', label_en: 'Aggregator' },
    ],
  },
  order_type: {
    key: 'order_type',
    label_ar: 'القناة',
    label_en: 'Channel',
    type: 'select',
    options: [
      { value: '', label_ar: 'الكل', label_en: 'All' },
      { value: 'dine_in', label_ar: 'صالة', label_en: 'Dine-In' },
      { value: 'takeaway', label_ar: 'تيك أواي', label_en: 'Takeaway' },
      { value: 'delivery', label_ar: 'دليفري', label_en: 'Delivery' },
      { value: 'aggregator', label_ar: 'تطبيقات', label_en: 'Aggregator' },
    ],
  },
  movement_type: { key: 'movement_type', label_ar: 'نوع الحركة', label_en: 'Movement', type: 'select' },
  user_id: { key: 'user_id', label_ar: 'المستخدم', label_en: 'User', type: 'text' },
  status: { key: 'status', label_ar: 'الحالة', label_en: 'Status', type: 'text' },
  search: { key: 'search', label_ar: 'بحث', label_en: 'Search', type: 'text' },
  group_by: { key: 'group_by', label_ar: 'تجميع حسب', label_en: 'Group By', type: 'select' },
  sort_by: { key: 'sort_by', label_ar: 'ترتيب حسب', label_en: 'Sort By', type: 'select' },
  sort_dir: {
    key: 'sort_dir',
    label_ar: 'الاتجاه',
    label_en: 'Direction',
    type: 'select',
    options: [
      { value: 'desc', label_ar: 'تنازلي', label_en: 'Descending' },
      { value: 'asc', label_ar: 'تصاعدي', label_en: 'Ascending' },
    ],
  },
  limit: { key: 'limit', label_ar: 'الحد الأقصى', label_en: 'Limit', type: 'number' },
};

const FORBIDDEN_RAW_SQL_PATTERN =
  /\b(SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|PRAGMA|UNION|EXEC)\b|;|--|\/\*/i;

const VALID_AGGREGATIONS: ReadonlySet<CustomReportAggregation> = new Set([
  'sum',
  'count',
  'avg',
  'min',
  'max',
]);

const VALID_ALLOWED_ROLES: ReadonlySet<'owner' | 'accountant' | 'manager'> = new Set([
  'owner',
  'accountant',
  'manager',
]);

function safeText(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return fallback;
}

function assertSafeIdentifier(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || FORBIDDEN_RAW_SQL_PATTERN.test(trimmed) || !/^[a-zA-Z0-9_.-]+$/.test(trimmed)) {
    throw new Error(`INVALID_CUSTOM_REPORT_BLUEPRINT: unsafe ${label} '${value}'`);
  }
  return trimmed;
}

function assertSafeText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`INVALID_CUSTOM_REPORT_BLUEPRINT: missing ${label}`);
  }
  const trimmed = value.trim();
  if (FORBIDDEN_RAW_SQL_PATTERN.test(trimmed)) {
    throw new Error(`INVALID_CUSTOM_REPORT_BLUEPRINT: SQL syntax forbidden in ${label}`);
  }
  return trimmed;
}

export function validateCustomReportBlueprint(raw: unknown): CustomReportBlueprint {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('INVALID_CUSTOM_REPORT_BLUEPRINT: blueprint must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const datasetRaw = typeof obj['dataset'] === 'string' ? obj['dataset'].trim() : '';
  if (!Object.prototype.hasOwnProperty.call(CUSTOM_REPORT_DATASETS, datasetRaw)) {
    throw new Error(`INVALID_CUSTOM_REPORT_BLUEPRINT: unsupported dataset '${datasetRaw}'`);
  }
  const dataset = CUSTOM_REPORT_DATASETS[datasetRaw as CustomReportDatasetId];
  const validColSet = new Set(dataset.columns.map((c) => c.key));

  const id = obj['id']
    ? assertSafeIdentifier(safeText(obj['id']), 'id')
    : `cust_rep_${crypto.randomUUID().slice(0, 8)}`;
  const titleAr = assertSafeText(obj['title_ar'], 'title_ar');
  const titleEn =
    typeof obj['title_en'] === 'string' && obj['title_en'].trim()
      ? assertSafeText(obj['title_en'], 'title_en')
      : titleAr;
  const descriptionAr =
    typeof obj['description_ar'] === 'string' && obj['description_ar'].trim()
      ? assertSafeText(obj['description_ar'], 'description_ar')
      : dataset.title_ar;
  const descriptionEn =
    typeof obj['description_en'] === 'string' && obj['description_en'].trim()
      ? assertSafeText(obj['description_en'], 'description_en')
      : dataset.title_en;

  const rawCols = Array.isArray(obj['columns'])
    ? obj['columns']
    : dataset.columns.map((c) => c.key);
  const columns = rawCols.map((c) => {
    const col = assertSafeIdentifier(safeText(c), 'column');
    if (!validColSet.has(col)) {
      throw new Error(`INVALID_CUSTOM_REPORT_BLUEPRINT: unknown column '${col}' for ${dataset.id}`);
    }
    return col;
  });
  if (columns.length === 0) {
    throw new Error('INVALID_CUSTOM_REPORT_BLUEPRINT: at least 1 column required');
  }

  const rawFilters = Array.isArray(obj['filter_keys'])
    ? obj['filter_keys']
    : [...dataset.supported_filters];
  const validFilterSet = new Set(dataset.supported_filters);
  const filterKeys = rawFilters.map((f) => {
    const fk = assertSafeIdentifier(safeText(f), 'filter_key');
    if (!validFilterSet.has(fk)) {
      throw new Error(
        `INVALID_CUSTOM_REPORT_BLUEPRINT: unsupported filter '${fk}' for ${dataset.id}`,
      );
    }
    return fk;
  });

  let groupBy: string | null = null;
  if (obj['group_by'] !== undefined && obj['group_by'] !== null && obj['group_by'] !== '') {
    const g = assertSafeIdentifier(safeText(obj['group_by']), 'group_by');
    if (!validColSet.has(g)) {
      throw new Error(`INVALID_CUSTOM_REPORT_BLUEPRINT: invalid group_by '${g}'`);
    }
    groupBy = g;
  }

  const aggregations: Array<{ field: string; op: CustomReportAggregation; alias?: string }> = [];
  if (Array.isArray(obj['aggregations'])) {
    for (const item of obj['aggregations']) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new Error('INVALID_CUSTOM_REPORT_BLUEPRINT: invalid aggregation item');
      }
      const rec = item as Record<string, unknown>;
      const field = assertSafeIdentifier(safeText(rec['field']), 'aggregation.field');
      const op = safeText(rec['op']).trim() as CustomReportAggregation;
      if (!validColSet.has(field) || !VALID_AGGREGATIONS.has(op)) {
        throw new Error(`INVALID_CUSTOM_REPORT_BLUEPRINT: invalid aggregation '${field}:${op}'`);
      }
      const alias =
        typeof rec['alias'] === 'string' && rec['alias'].trim()
          ? assertSafeIdentifier(rec['alias'], 'aggregation.alias')
          : undefined;
      aggregations.push({ field, op, ...(alias ? { alias } : {}) });
    }
  }

  let sortBy: string | null = null;
  if (obj['sort_by'] !== undefined && obj['sort_by'] !== null && obj['sort_by'] !== '') {
    sortBy = assertSafeIdentifier(safeText(obj['sort_by']), 'sort_by');
  }
  const sortDir = obj['sort_dir'] === 'asc' ? 'asc' : 'desc';

  const rawRoles = Array.isArray(obj['allowed_roles'])
    ? obj['allowed_roles']
    : ['owner', 'accountant', 'manager'];
  const allowedRoles = rawRoles
    .map((r) => String(r).trim())
    .filter((r): r is 'owner' | 'accountant' | 'manager' =>
      VALID_ALLOWED_ROLES.has(r as 'owner' | 'accountant' | 'manager'),
    );
  if (allowedRoles.length === 0) {
    throw new Error('INVALID_CUSTOM_REPORT_BLUEPRINT: allowed_roles must include at least one valid role');
  }

  const rawLimit = typeof obj['limit'] === 'number' ? obj['limit'] : 200;
  const limit = Math.max(1, Math.min(1000, Math.trunc(rawLimit)));

  const extraPlugins = Array.isArray(obj['required_plugins'])
    ? obj['required_plugins'].map((p) => assertSafeIdentifier(String(p), 'required_plugin'))
    : [];
  const requiredPlugins = Array.from(new Set([...dataset.required_plugins, ...extraPlugins]));

  const defaultFilters: Record<string, string | number | boolean> = {};
  if (obj['default_filters'] && typeof obj['default_filters'] === 'object' && !Array.isArray(obj['default_filters'])) {
    for (const [k, v] of Object.entries(obj['default_filters'] as Record<string, unknown>)) {
      const safeK = assertSafeIdentifier(k, 'default_filters.key');
      if (typeof v === 'string') {
        if (FORBIDDEN_RAW_SQL_PATTERN.test(v)) {
          throw new Error('INVALID_CUSTOM_REPORT_BLUEPRINT: unsafe default filter value');
        }
        defaultFilters[safeK] = v;
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        defaultFilters[safeK] = v;
      }
    }
  }

  return {
    id,
    title_ar: titleAr,
    title_en: titleEn,
    description_ar: descriptionAr,
    description_en: descriptionEn,
    dataset: dataset.id,
    required_plugins: requiredPlugins,
    allowed_roles: allowedRoles,
    columns,
    filter_keys: filterKeys,
    default_filters: defaultFilters,
    group_by: groupBy,
    aggregations,
    sort_by: sortBy,
    sort_dir: sortDir,
    limit,
    created_by: typeof obj['created_by'] === 'string' ? obj['created_by'] : undefined,
    created_at: typeof obj['created_at'] === 'string' ? obj['created_at'] : undefined,
    updated_at: typeof obj['updated_at'] === 'string' ? obj['updated_at'] : undefined,
  };
}

export function resolveDefaultReportsDir(nexcoreHome?: string): string {
  if (nexcoreHome && nexcoreHome.trim()) {
    return path.resolve(nexcoreHome.trim(), 'reports');
  }
  const envDir = process.env['NEXCORE_REPORTS_DIR'];
  if (envDir && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  const home = process.env['NEXCORE_HOME'] || path.join(os.homedir(), '.nexcore');
  return path.resolve(home, 'reports');
}

export function getAllowedReportsDirs(): string[] {
  const homeDir = path.resolve(process.env['NEXCORE_HOME'] || path.join(os.homedir(), '.nexcore'));
  const candidates = [resolveDefaultReportsDir(), homeDir];
  if (process.env['VITEST'] === 'true' || process.env['NODE_ENV'] === 'test') {
    candidates.push(os.tmpdir(), process.cwd());
  }
  return Array.from(new Set(candidates.map((d) => path.resolve(d))));
}

export function resolveSafeReportsDir(reportsDir?: string): string {
  if (!reportsDir || !reportsDir.trim()) {
    return resolveDefaultReportsDir();
  }
  return assertPathWithinAllowedRoots(reportsDir.trim(), getAllowedReportsDirs(), {
    label: 'reports_dir',
    allowExactRoot: true,
  });
}

export class CustomReportStore {
  private readonly filePath: string | null;
  private readonly inMemoryRecords: Map<string, CustomReportBlueprint> = new Map();

  public constructor(options: { reportsDir?: string; inMemoryOnly?: boolean } = {}) {
    if (options.inMemoryOnly) {
      this.filePath = null;
    } else {
      const dir = resolveSafeReportsDir(options.reportsDir);
      this.filePath = path.join(dir, 'custom-reports.json');
    }
  }

  private readAllRaw(): CustomReportBlueprint[] {
    if (!this.filePath) {
      return Array.from(this.inMemoryRecords.values());
    }
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    const content = fs.readFileSync(this.filePath, 'utf8');
    const parsed = JSON.parse(content) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map((item) => validateCustomReportBlueprint(item));
  }

  private writeAll(items: CustomReportBlueprint[]): void {
    if (!this.filePath) {
      this.inMemoryRecords.clear();
      for (const item of items) {
        this.inMemoryRecords.set(item.id, item);
      }
      return;
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
  }

  public list(): CustomReportBlueprint[] {
    return this.readAllRaw();
  }

  public getById(reportId: string): CustomReportBlueprint | null {
    return this.readAllRaw().find((r) => r.id === reportId) ?? null;
  }

  public save(rawBlueprint: unknown, actorId: string): CustomReportBlueprint {
    const validated = validateCustomReportBlueprint(rawBlueprint);
    const now = new Date().toISOString();
    const all = this.readAllRaw();
    const existingIdx = all.findIndex((r) => r.id === validated.id);
    const record: CustomReportBlueprint = {
      ...validated,
      created_by: existingIdx >= 0 ? (all[existingIdx]?.created_by ?? actorId) : actorId,
      created_at: existingIdx >= 0 ? (all[existingIdx]?.created_at ?? now) : now,
      updated_at: now,
    };
    if (existingIdx >= 0) {
      all[existingIdx] = record;
    } else {
      all.push(record);
    }
    this.writeAll(all);
    return record;
  }

  public delete(reportId: string): boolean {
    const all = this.readAllRaw();
    const next = all.filter((r) => r.id !== reportId);
    if (next.length === all.length) {
      return false;
    }
    this.writeAll(next);
    return true;
  }
}

export function toCustomReportCatalogEntry(bp: CustomReportBlueprint): ReportCatalogEntry {
  const filters: ReportFilterFieldDescriptor[] = bp.filter_keys
    .map((key) => COMMON_FILTER_SPECS[key])
    .filter((f): f is ReportFilterFieldDescriptor => f !== undefined);
  filters.push(COMMON_FILTER_SPECS['sort_dir']!);
  filters.push(COMMON_FILTER_SPECS['limit']!);

  return {
    id: bp.id,
    kind: 'custom',
    action_name: 'reports.custom.run',
    title_ar: bp.title_ar,
    title_en: bp.title_en,
    description_ar: bp.description_ar,
    description_en: bp.description_en,
    category: 'custom',
    required_plugins: bp.required_plugins,
    filters,
    default_filters: bp.default_filters,
    blueprint: bp,
  };
}

function queryDatasetRows(
  db: DatabaseSync,
  dataset: CustomReportDatasetId,
  filters: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const fromDate = typeof filters['from_date'] === 'string' && filters['from_date'].trim() ? filters['from_date'].trim() : null;
  const toDate = typeof filters['to_date'] === 'string' && filters['to_date'].trim() ? filters['to_date'].trim() : null;
  const branchId = typeof filters['branch_id'] === 'string' && filters['branch_id'].trim() && filters['branch_id'] !== 'all' ? filters['branch_id'].trim() : null;
  const categoryId = typeof filters['category_id'] === 'string' && filters['category_id'].trim() ? filters['category_id'].trim() : null;
  const itemId = typeof filters['item_id'] === 'string' && filters['item_id'].trim() ? filters['item_id'].trim() : null;
  const orderType = typeof filters['order_type'] === 'string' && filters['order_type'].trim() ? filters['order_type'].trim() : null;
  const paymentMethod = typeof filters['payment_method'] === 'string' && filters['payment_method'].trim() ? filters['payment_method'].trim() : null;
  const accountCode = typeof filters['account_code'] === 'string' && filters['account_code'].trim() ? filters['account_code'].trim() : null;
  const partyType = typeof filters['party_type'] === 'string' && filters['party_type'].trim() && filters['party_type'] !== 'all' ? filters['party_type'].trim() : null;
  const partyId = typeof filters['party_id'] === 'string' && filters['party_id'].trim() ? filters['party_id'].trim() : null;
  const warehouseId = typeof filters['warehouse_id'] === 'string' && filters['warehouse_id'].trim() ? filters['warehouse_id'].trim() : null;
  const movementType = typeof filters['movement_type'] === 'string' && filters['movement_type'].trim() ? filters['movement_type'].trim() : null;
  const userId = typeof filters['user_id'] === 'string' && filters['user_id'].trim() ? filters['user_id'].trim() : null;
  const status = typeof filters['status'] === 'string' && filters['status'].trim() ? filters['status'].trim() : null;
  const search = typeof filters['search'] === 'string' && filters['search'].trim() ? `%${filters['search'].trim().toLowerCase()}%` : null;

  if (dataset === 'sales_items') {
    const rawRows = db
      .prepare(
        `SELECT substr(o.created_at, 1, 10) AS entry_date,
                o.branch_id,
                b.name AS branch_name,
                o.order_number,
                o.order_type,
                c.name AS category_name,
                i.sku AS item_sku,
                i.name AS item_name,
                oi.quantity,
                oi.line_total_piasters,
                oi.vat_applicable,
                oi.tax_rate_bps,
                btp.price_includes_tax,
                o.subtotal_piasters AS order_subtotal_piasters,
                o.discount_piasters AS order_discount_piasters,
                oi.line_food_cost_milli_piasters
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN branches b ON b.id = o.branch_id
         JOIN branch_tax_policies btp ON btp.id = oi.tax_policy_id
         JOIN items i ON i.id = oi.item_id
         JOIN categories c ON c.id = i.category_id
         WHERE o.status IN ('completed', 'out_with_courier')
           AND oi.voided_at IS NULL
           AND (? IS NULL OR substr(o.created_at, 1, 10) >= ?)
           AND (? IS NULL OR substr(o.created_at, 1, 10) <= ?)
           AND (? IS NULL OR o.branch_id = ?)
           AND (? IS NULL OR i.category_id = ?)
           AND (? IS NULL OR oi.item_id = ?)
           AND (? IS NULL OR o.order_type = ?)
           AND (? IS NULL OR lower(i.name || ' ' || i.sku || ' ' || o.order_number) LIKE ?)
         ORDER BY o.created_at DESC`,
      )
      .all(
        fromDate, fromDate,
        toDate, toDate,
        branchId, branchId,
        categoryId, categoryId,
        itemId, itemId,
        orderType, orderType,
        search, search,
      ) as Array<{
      entry_date: string;
      branch_id: string;
      branch_name: string;
      order_number: string;
      order_type: string;
      category_name: string;
      item_sku: string;
      item_name: string;
      quantity: number;
      line_total_piasters: number;
      vat_applicable: number;
      tax_rate_bps: number;
      price_includes_tax: number;
      order_subtotal_piasters: number;
      order_discount_piasters: number;
      line_food_cost_milli_piasters: number;
    }>;

    return rawRows.map((r) => {
      const exVatBeforeDisc =
        r.price_includes_tax === 1 && r.vat_applicable === 1 && r.tax_rate_bps > 0
          ? Math.round((r.line_total_piasters * 10000) / (10000 + r.tax_rate_bps))
          : r.line_total_piasters;
      const proratedDiscount =
        r.order_discount_piasters > 0 && r.order_subtotal_piasters > 0
          ? Math.round((r.order_discount_piasters * exVatBeforeDisc) / r.order_subtotal_piasters)
          : 0;
      const netRevenue = Math.max(0, exVatBeforeDisc - proratedDiscount);
      const cogs = Math.round(Number(r.line_food_cost_milli_piasters) / 1000);
      return {
        entry_date: r.entry_date,
        branch_id: r.branch_id,
        branch_name: r.branch_name,
        order_number: r.order_number,
        order_type: r.order_type,
        category_name: r.category_name,
        item_sku: r.item_sku,
        item_name: r.item_name,
        quantity: Number(r.quantity),
        net_revenue_piasters: netRevenue,
        cogs_piasters: cogs,
        gross_profit_piasters: netRevenue - cogs,
      };
    });
  }

  if (dataset === 'orders_payments') {
    return db
      .prepare(
        `SELECT substr(o.created_at, 1, 10) AS entry_date,
                o.branch_id,
                b.name AS branch_name,
                o.order_number,
                o.order_type,
                op.payment_method,
                u.name AS cashier_name,
                o.status,
                CASE WHEN op.payment_kind = 'refund' THEN -op.amount_piasters ELSE op.amount_piasters END AS amount_piasters
         FROM order_payments op
         JOIN orders o ON o.id = op.order_id
         JOIN branches b ON b.id = o.branch_id
         JOIN users u ON u.id = o.created_by
         WHERE op.payment_kind IN ('sale', 'refund')
           AND (? IS NULL OR substr(o.created_at, 1, 10) >= ?)
           AND (? IS NULL OR substr(o.created_at, 1, 10) <= ?)
           AND (? IS NULL OR o.branch_id = ?)
           AND (? IS NULL OR op.payment_method = ?)
           AND (? IS NULL OR o.order_type = ?)
           AND (? IS NULL OR o.created_by = ?)
           AND (? IS NULL OR o.status = ?)
           AND (? IS NULL OR lower(o.order_number || ' ' || u.name) LIKE ?)
         ORDER BY op.created_at DESC`,
      )
      .all(
        fromDate, fromDate,
        toDate, toDate,
        branchId, branchId,
        paymentMethod, paymentMethod,
        orderType, orderType,
        userId, userId,
        status, status,
        search, search,
      );
  }

  if (dataset === 'gl_lines') {
    return db
      .prepare(
        `SELECT je.entry_date,
                je.branch_id,
                je.entry_number,
                a.code AS account_code,
                a.name AS account_name,
                je.reference_type,
                je.description,
                jl.debit_piasters,
                jl.credit_piasters
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE (? IS NULL OR je.entry_date >= ?)
           AND (? IS NULL OR je.entry_date <= ?)
           AND (? IS NULL OR je.branch_id = ?)
           AND (? IS NULL OR a.code = ?)
           AND (? IS NULL OR jl.subledger_entity_type = ?)
           AND (? IS NULL OR lower(je.entry_number || ' ' || je.description || ' ' || a.name) LIKE ?)
         ORDER BY je.entry_date DESC, je.rowid DESC`,
      )
      .all(
        fromDate, fromDate,
        toDate, toDate,
        branchId, branchId,
        accountCode, accountCode,
        partyType, partyType,
        search, search,
      );
  }

  if (dataset === 'stock_movements') {
    return db
      .prepare(
        `SELECT substr(sm.created_at, 1, 10) AS entry_date,
                w.branch_id,
                w.name AS warehouse_name,
                i.sku AS item_sku,
                i.name AS item_name,
                sm.movement_type,
                sm.quantity_delta_base_units,
                sm.cost_piasters_total
         FROM stock_movements sm
         JOIN warehouses w ON w.id = sm.warehouse_id
         JOIN items i ON i.id = sm.item_id
         WHERE (? IS NULL OR substr(sm.created_at, 1, 10) >= ?)
           AND (? IS NULL OR substr(sm.created_at, 1, 10) <= ?)
           AND (? IS NULL OR w.branch_id = ?)
           AND (? IS NULL OR sm.warehouse_id = ?)
           AND (? IS NULL OR i.category_id = ?)
           AND (? IS NULL OR sm.item_id = ?)
           AND (? IS NULL OR sm.movement_type = ?)
           AND (? IS NULL OR lower(i.name || ' ' || i.sku || ' ' || w.name) LIKE ?)
         ORDER BY sm.created_at DESC, sm.rowid DESC`,
      )
      .all(
        fromDate, fromDate,
        toDate, toDate,
        branchId, branchId,
        warehouseId, warehouseId,
        categoryId, categoryId,
        itemId, itemId,
        movementType, movementType,
        search, search,
      );
  }

  if (dataset === 'purchases') {
    return db
      .prepare(
        `SELECT pi.invoice_date AS entry_date,
                pi.branch_id,
                pi.invoice_number,
                s.name AS supplier_name,
                pi.status,
                pi.subtotal_piasters,
                pi.vat_piasters,
                pi.total_piasters,
                MAX(0, pi.total_piasters - pi.paid_amount_piasters) AS outstanding_piasters
         FROM purchase_invoices pi
         JOIN suppliers s ON s.id = pi.supplier_id
         WHERE (? IS NULL OR pi.invoice_date >= ?)
           AND (? IS NULL OR pi.invoice_date <= ?)
           AND (? IS NULL OR pi.branch_id = ?)
           AND (? IS NULL OR pi.supplier_id = ?)
           AND (? IS NULL OR pi.status = ?)
           AND (? IS NULL OR lower(pi.invoice_number || ' ' || s.name) LIKE ?)
         ORDER BY pi.invoice_date DESC`,
      )
      .all(
        fromDate, fromDate,
        toDate, toDate,
        branchId, branchId,
        partyId, partyId,
        status, status,
        search, search,
      );
  }

  if (dataset === 'expenses') {
    const v26Active = isV26SchemaApplied(db);
    return db
      .prepare(
        `SELECT substr(e.created_at, 1, 10) AS entry_date,
                e.branch_id,
                ec.name AS category_name,
                e.paid_from_account_role,
                COALESCE(e.notes, '') AS notes,
                e.amount_piasters
         FROM expenses e
         JOIN expense_categories ec ON ec.id = e.category_id
         WHERE (? IS NULL OR substr(e.created_at, 1, 10) >= ?)
           AND (? IS NULL OR substr(e.created_at, 1, 10) <= ?)
           AND (? IS NULL OR e.branch_id = ?)
           AND (? IS NULL OR e.category_id = ?)
           AND (? IS NULL OR lower(ec.name || ' ' || COALESCE(e.notes, '')) LIKE ?)${v26Active ? '\n           AND e.docstatus = 1' : ''}
         ORDER BY e.created_at DESC`,
      )
      .all(
        fromDate, fromDate,
        toDate, toDate,
        branchId, branchId,
        categoryId, categoryId,
        search, search,
      );
  }

  if (dataset === 'shifts') {
    return db
      .prepare(
        `SELECT substr(s.opened_at, 1, 10) AS entry_date,
                s.branch_id,
                u.name AS cashier_name,
                s.status,
                s.opening_float_piasters,
                COALESCE(s.counted_cash_piasters, 0) AS counted_cash_piasters,
                COALESCE(s.variance_cash_piasters, 0) AS variance_cash_piasters
         FROM shifts s
         JOIN users u ON u.id = s.cashier_user_id
         WHERE (? IS NULL OR substr(s.opened_at, 1, 10) >= ?)
           AND (? IS NULL OR substr(s.opened_at, 1, 10) <= ?)
           AND (? IS NULL OR s.branch_id = ?)
           AND (? IS NULL OR s.cashier_user_id = ?)
           AND (? IS NULL OR s.status = ?)
         ORDER BY s.opened_at DESC`,
      )
      .all(
        fromDate, fromDate,
        toDate, toDate,
        branchId, branchId,
        userId, userId,
        status, status,
      );
  }

  return db
    .prepare(
      `SELECT c.id AS customer_id,
              c.name AS customer_name,
              c.phone_display,
              COUNT(o.id) AS order_count,
              COALESCE(SUM(o.total_piasters), 0) AS total_spent_piasters
       FROM customers c
       LEFT JOIN orders o
         ON o.customer_id = c.id
        AND o.status IN ('completed', 'out_with_courier')
        AND (? IS NULL OR substr(o.created_at, 1, 10) >= ?)
        AND (? IS NULL OR substr(o.created_at, 1, 10) <= ?)
        AND (? IS NULL OR o.branch_id = ?)
       WHERE (? IS NULL OR lower(c.name || ' ' || c.phone_display) LIKE ?)
       GROUP BY c.id, c.name, c.phone_display
       ORDER BY total_spent_piasters DESC`,
    )
    .all(
      fromDate, fromDate,
      toDate, toDate,
      branchId, branchId,
      search, search,
    );
}

function aggregateGroupedRows(
  rows: Array<Record<string, unknown>>,
  blueprint: CustomReportBlueprint,
  dataset: DatasetDefinition,
): { columns: ReportColumnDescriptor[]; rows: Array<Record<string, unknown>> } {
  const colSpecMap = new Map(dataset.columns.map((c) => [c.key, c]));
  const groupKey = blueprint.group_by;

  if (!groupKey) {
    const selectedCols: ReportColumnDescriptor[] = blueprint.columns
      .map((k) => colSpecMap.get(k))
      .filter((c): c is DatasetColumnSpec => c !== undefined)
      .map(({ key, label_ar, label_en, format }) => ({ key, label_ar, label_en, format }));

    const projected = rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const col of selectedCols) {
        out[col.key] = row[col.key] ?? '';
      }
      return out;
    });
    return { columns: selectedCols, rows: projected };
  }

  const aggs =
    blueprint.aggregations && blueprint.aggregations.length > 0
      ? blueprint.aggregations
      : dataset.columns
          .filter((c) => c.numeric && blueprint.columns.includes(c.key))
          .map((c) => ({ field: c.key, op: 'sum' as const, alias: c.key }));

  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const row of rows) {
    const keyVal = safeText(row[groupKey]);
    const bucket = groups.get(keyVal) ?? [];
    bucket.push(row);
    groups.set(keyVal, bucket);
  }

  const resultCols: ReportColumnDescriptor[] = [];
  const groupSpec = colSpecMap.get(groupKey);
  if (groupSpec) {
    resultCols.push({
      key: groupSpec.key,
      label_ar: groupSpec.label_ar,
      label_en: groupSpec.label_en,
      format: groupSpec.format,
    });
  }
  resultCols.push({
    key: 'row_count',
    label_ar: 'العدد',
    label_en: 'Count',
    format: 'integer',
  });
  for (const agg of aggs) {
    const spec = colSpecMap.get(agg.field);
    const outKey = agg.alias ?? agg.field;
    if (!resultCols.some((c) => c.key === outKey)) {
      resultCols.push({
        key: outKey,
        label_ar: spec?.label_ar ?? outKey,
        label_en: spec?.label_en ?? outKey,
        format: agg.op === 'count' ? 'integer' : (spec?.format ?? 'integer'),
      });
    }
  }

  const outRows: Array<Record<string, unknown>> = [];
  for (const [keyVal, bucket] of groups.entries()) {
    const out: Record<string, unknown> = {
      [groupKey]: keyVal,
      row_count: bucket.length,
    };
    for (const agg of aggs) {
      const outKey = agg.alias ?? agg.field;
      const nums = bucket.map((r) => Number(r[agg.field] ?? 0));
      if (agg.op === 'count') {
        out[outKey] = bucket.length;
      } else if (agg.op === 'sum') {
        out[outKey] = nums.reduce((s, n) => s + n, 0);
      } else if (agg.op === 'avg') {
        out[outKey] = nums.length > 0 ? Math.round(nums.reduce((s, n) => s + n, 0) / nums.length) : 0;
      } else if (agg.op === 'min') {
        out[outKey] = nums.length > 0 ? Math.min(...nums) : 0;
      } else {
        out[outKey] = nums.length > 0 ? Math.max(...nums) : 0;
      }
    }
    outRows.push(out);
  }
  return { columns: resultCols, rows: outRows };
}

export function assertPluginsEnabledForReport(
  db: DatabaseSync,
  harness: NexCorePluginHarness,
  requiredPlugins: readonly string[],
  branchId: string | null | undefined,
): void {
  const targetBranches =
    branchId && branchId !== 'all'
      ? [branchId]
      : (
          db
            .prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY rowid ASC')
            .all() as Array<{ id: string }>
        ).map((b) => b.id);

  if (targetBranches.length === 0) {
    return;
  }

  for (const pluginId of requiredPlugins) {
    const enabledOnSome = targetBranches.some((bId) =>
      harness.isPluginEnabled(db, bId, pluginId),
    );
    const enabledOnTarget =
      branchId && branchId !== 'all'
        ? harness.isPluginEnabled(db, branchId, pluginId)
        : enabledOnSome;
    if (!enabledOnTarget) {
      throw new Error(
        `PLUGIN_DISABLED: plugin '${pluginId}' is disabled for branch '${branchId ?? 'active'}'`,
      );
    }
  }
}

export function executeCustomReportBlueprint(options: {
  db: DatabaseSync;
  harness: NexCorePluginHarness;
  blueprint: CustomReportBlueprint;
  filters: Record<string, unknown>;
  actorRole: string;
  actorBranchId: string | null;
}): ReportExecutionResult {
  const { db, harness, blueprint, filters, actorRole, actorBranchId } = options;

  if (actorRole !== 'owner' && actorRole !== 'accountant' && actorRole !== 'manager' && actorRole !== 'ai_agent') {
    throw new Error(`RBAC_DENIED: role '${actorRole}' cannot access NexReports`);
  }
  if (
    actorRole !== 'ai_agent' &&
    !blueprint.allowed_roles.some((r) => r === actorRole)
  ) {
    throw new Error(`RBAC_DENIED: role '${actorRole}' is not permitted for custom report '${blueprint.id}'`);
  }

  const mergedFilters: Record<string, unknown> = {
    ...(blueprint.default_filters ?? {}),
    ...filters,
  };
  let requestedBranch =
    typeof mergedFilters['branch_id'] === 'string' && mergedFilters['branch_id'].trim()
      ? mergedFilters['branch_id'].trim()
      : undefined;

  if (actorRole === 'manager' && actorBranchId) {
    if (requestedBranch && requestedBranch !== actorBranchId) {
      throw new Error(`BRANCH_ACCESS_DENIED: manager cannot query branch '${requestedBranch}'`);
    }
    requestedBranch = actorBranchId;
    mergedFilters['branch_id'] = actorBranchId;
  }

  const allRequired = Array.from(new Set(['nexcore.plugin.nexreports', ...blueprint.required_plugins]));
  assertPluginsEnabledForReport(db, harness, allRequired, requestedBranch ?? actorBranchId);

  const dataset = CUSTOM_REPORT_DATASETS[blueprint.dataset];
  const rawRows = queryDatasetRows(db, blueprint.dataset, mergedFilters);
  const effectiveGroupBy =
    typeof mergedFilters['group_by'] === 'string' && mergedFilters['group_by'].trim()
      ? mergedFilters['group_by'].trim()
      : blueprint.group_by;

  const effectiveBlueprint: CustomReportBlueprint = {
    ...blueprint,
    group_by: effectiveGroupBy && dataset.columns.some((c) => c.key === effectiveGroupBy)
      ? effectiveGroupBy
      : blueprint.group_by,
  };

  const { columns, rows } = aggregateGroupedRows(rawRows, effectiveBlueprint, dataset);

  const sortField =
    typeof mergedFilters['sort_by'] === 'string' && mergedFilters['sort_by'].trim()
      ? mergedFilters['sort_by'].trim()
      : effectiveBlueprint.sort_by;
  const sortDir =
    mergedFilters['sort_dir'] === 'asc' || mergedFilters['sort_dir'] === 'desc'
      ? mergedFilters['sort_dir']
      : (effectiveBlueprint.sort_dir ?? 'desc');

  if (sortField && columns.some((c) => c.key === sortField)) {
    rows.sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : safeText(av).localeCompare(safeText(bv));
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }

  const rawLimit = Number(mergedFilters['limit'] ?? effectiveBlueprint.limit ?? 200);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(1000, Math.trunc(rawLimit))) : 200;
  const limitedRows = rows.slice(0, limit);

  const kpis: ReportKpiCard[] = [
    {
      key: 'row_count',
      label_ar: 'عدد السجلات',
      label_en: 'Records',
      value: limitedRows.length,
      format: 'integer',
    },
  ];

  const primaryNumeric = columns.find((c) => c.format === 'currency_piasters');
  if (primaryNumeric) {
    const sumVal = limitedRows.reduce((s, r) => s + Number(r[primaryNumeric.key] ?? 0), 0);
    kpis.push({
      key: `sum_${primaryNumeric.key}`,
      label_ar: `إجمالي ${primaryNumeric.label_ar}`,
      label_en: `Total ${primaryNumeric.label_en}`,
      value: sumVal,
      format: 'currency_piasters',
    });
  }

  return {
    report_id: blueprint.id,
    title_ar: blueprint.title_ar,
    title_en: blueprint.title_en,
    generated_at: new Date().toISOString(),
    applied_filters: mergedFilters,
    kpis,
    columns,
    rows: limitedRows,
  };
}
