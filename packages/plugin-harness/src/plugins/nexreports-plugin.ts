import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildUtf8CsvBuffer,
  buildXlsxBuffer,
  parseIsoYearMonth,
  type DailyExportCellValue,
} from '@nexcore/accounting';
import {
  assertBranchExists,
  assertPathWithinAllowedRoots,
  defineAction,
  type ActionTransactionContext,
} from '@nexcore/core';
import { isV26SchemaApplied, isV27SchemaApplied } from '@nexcore/database';
import { computeStockVsGlParity } from '@nexcore/inventory';
import {
  assertPluginsEnabledForReport,
  COMMON_FILTER_SPECS,
  CustomReportStore,
  executeCustomReportBlueprint,
  resolveDefaultReportsDir,
  resolveSafeReportsDir,
  toCustomReportCatalogEntry,
} from '../custom-report-engine.js';
import { NexCorePluginHarness } from '../plugin-registry.js';
import type {
  ReportCatalogEntry,
  ReportColumnDescriptor,
  ReportExecutionResult,
  ReportKpiCard,
} from '../types.js';

const reportsHarness = new NexCorePluginHarness();

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function monthStartIso(): string {
  return `${todayIso().slice(0, 7)}-01`;
}

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') throw new Error(`${key} must be a string`);
  const t = val.trim();
  return t === '' ? undefined : t;
}

function optionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (val === true || val === 1 || val === '1' || val === 'true') return true;
  if (val === false || val === 0 || val === '0' || val === 'false') return false;
  throw new Error(`${key} must be a boolean`);
}

function optionalInt(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  if (val === undefined || val === null || val === '') return undefined;
  const parsed = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : Number.NaN;
  if (!Number.isInteger(parsed)) throw new Error(`${key} must be an integer`);
  return parsed;
}

function optionalDate(obj: Record<string, unknown>, key: string): string | undefined {
  const raw = optionalString(obj, key);
  if (!raw) return undefined;
  return parseIsoYearMonth(raw).datePart;
}

interface CallerReportScope {
  roleCode: string;
  actorBranchId: string | null;
  effectiveBranchId: string;
}

function resolveReportCallerScope(
  ctx: ActionTransactionContext,
  requestedBranchId: string | undefined,
  requiredPlugins: readonly string[],
): CallerReportScope {
  let roleCode = 'owner';
  let actorBranchId: string | null = null;

  if (ctx.actorType === 'user') {
    const row = ctx.db
      .prepare(
        `SELECT r.code AS role_code, u.branch_id
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1`,
      )
      .get(ctx.actorId ?? '') as { role_code: string; branch_id: string | null } | undefined;

    if (!row) {
      throw new Error('RBAC_DENIED: active user required for reports');
    }
    roleCode = row.role_code;
    actorBranchId = row.branch_id;
    if (roleCode !== 'owner' && roleCode !== 'accountant' && roleCode !== 'manager') {
      throw new Error(`RBAC_DENIED: role '${roleCode}' cannot access NexReports`);
    }
  }

  let effectiveBranchId = requestedBranchId?.trim() || '';
  if (roleCode === 'manager' && actorBranchId) {
    if (effectiveBranchId === 'all' || (effectiveBranchId && effectiveBranchId !== actorBranchId)) {
      throw new Error(
        `BRANCH_ACCESS_DENIED: manager '${ctx.actorId ?? ''}' cannot access branch '${effectiveBranchId}'`,
      );
    }
    effectiveBranchId = actorBranchId;
  }

  if (effectiveBranchId) {
    effectiveBranchId = assertBranchExists(ctx.db, effectiveBranchId, { allowAll: true });
  }

  if (!effectiveBranchId) {
    if (actorBranchId) {
      effectiveBranchId = actorBranchId;
    } else if (roleCode === 'owner' || roleCode === 'accountant' || ctx.actorType === 'system' || ctx.actorType === 'ai_agent') {
      const defBranch = ctx.db
        .prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY rowid ASC LIMIT 1')
        .get() as { id: string } | undefined;
      effectiveBranchId = defBranch?.id ?? 'all';
    } else {
      effectiveBranchId = 'all';
    }
  }

  assertPluginsEnabledForReport(
    ctx.db,
    reportsHarness,
    ['nexcore.plugin.nexreports', ...requiredPlugins],
    effectiveBranchId === 'all' ? undefined : effectiveBranchId,
  );

  return {
    roleCode,
    actorBranchId,
    effectiveBranchId,
  };
}

export const BUILTIN_REPORT_CATALOG: readonly ReportCatalogEntry[] = [
  {
    id: 'balance_sheet',
    kind: 'builtin',
    action_name: 'reports.builtin.balanceSheet',
    title_ar: 'الميزانية العمومية',
    title_en: 'Balance Sheet',
    description_ar: 'الأصول والالتزامات وحقوق الملكية وصافي الربح الجاري بميزان متطابق 100%.',
    description_en: 'Assets, liabilities, equity, and live net P&L verified to zero variance.',
    category: 'financial',
    required_plugins: ['nexcore.plugin.nexbooks'],
    filters: [
      COMMON_FILTER_SPECS['as_of_date']!,
      COMMON_FILTER_SPECS['branch_id']!,
    ],
    default_filters: { branch_id: 'all' },
  },
  {
    id: 'gl_detail',
    kind: 'builtin',
    action_name: 'reports.builtin.glDetail',
    title_ar: 'كشف الأستاذ العام التفصيلي',
    title_en: 'General Ledger Detail',
    description_ar: 'حركة الحسابات التفصيلية مع رصيد أول المدة والرصيد التراكمي والطرف المساعد.',
    description_en: 'Chronological GL entries with opening, running, and closing balances.',
    category: 'financial',
    required_plugins: ['nexcore.plugin.nexbooks'],
    filters: [
      COMMON_FILTER_SPECS['from_date']!,
      COMMON_FILTER_SPECS['to_date']!,
      COMMON_FILTER_SPECS['branch_id']!,
      COMMON_FILTER_SPECS['account_id']!,
      COMMON_FILTER_SPECS['party_type']!,
      COMMON_FILTER_SPECS['party_id']!,
      COMMON_FILTER_SPECS['search']!,
      COMMON_FILTER_SPECS['limit']!,
    ],
  },
  {
    id: 'ar_ap_aging',
    kind: 'builtin',
    action_name: 'reports.builtin.aging',
    title_ar: 'أعمار الديون وكشف الأطراف',
    title_en: 'AR/AP Aging & Parties',
    description_ar: 'تصنيف مستحقات الموردين والعملاء والمناديب والمنصات (0-30 / 31-60 / 61-90 / +90 يوم).',
    description_en: '0-30 / 31-60 / 61-90 / 90+ day aging across suppliers, customers, couriers, and aggregators.',
    category: 'financial',
    required_plugins: ['nexcore.plugin.nexbooks'],
    filters: [
      COMMON_FILTER_SPECS['as_of_date']!,
      COMMON_FILTER_SPECS['branch_id']!,
      COMMON_FILTER_SPECS['party_type']!,
      COMMON_FILTER_SPECS['party_id']!,
    ],
  },
  {
    id: 'gross_profit',
    kind: 'builtin',
    action_name: 'reports.builtin.grossProfit',
    title_ar: 'ربحية الأصناف والهامش',
    title_en: 'Gross Profit & Margins',
    description_ar: 'صافي المبيعات بدون ضريبة وتكلفة البضاعة والربح ونسبة الهامش والمساهمة.',
    description_en: 'Ex-VAT sales, COGS, gross profit, margin %, and contribution grouped dynamically.',
    category: 'pos',
    required_plugins: ['nexcore.plugin.nexbooks', 'nexcore.plugin.nexcash'],
    filters: [
      COMMON_FILTER_SPECS['from_date']!,
      COMMON_FILTER_SPECS['to_date']!,
      COMMON_FILTER_SPECS['branch_id']!,
      COMMON_FILTER_SPECS['category_id']!,
      COMMON_FILTER_SPECS['item_id']!,
      {
        ...COMMON_FILTER_SPECS['group_by']!,
        options: [
          { value: 'item', label_ar: 'حسب الصنف', label_en: 'By Item' },
          { value: 'category', label_ar: 'حسب القسم', label_en: 'By Category' },
          { value: 'branch', label_ar: 'حسب الفرع', label_en: 'By Branch' },
          { value: 'day', label_ar: 'حسب اليوم', label_en: 'By Day' },
        ],
      },
      COMMON_FILTER_SPECS['sort_dir']!,
      COMMON_FILTER_SPECS['limit']!,
    ],
    default_filters: { group_by: 'item', sort_dir: 'desc' },
  },
  {
    id: 'stock_ledger',
    kind: 'builtin',
    action_name: 'reports.builtin.stockLedger',
    title_ar: 'حركة المخزون ومطابقة الدفتر',
    title_en: 'Stock Ledger & GL Parity',
    description_ar: 'كشف حركات المخزن المتراكم مع فحص التطابق اللحظي بـ 0 قرش فرق ضد حساب المخزون 1210.',
    description_en: 'Chronological stock movements and live 0-piaster Stock-vs-GL check on account 1210.',
    category: 'inventory',
    required_plugins: ['nexcore.plugin.nexstock'],
    filters: [
      COMMON_FILTER_SPECS['from_date']!,
      COMMON_FILTER_SPECS['to_date']!,
      COMMON_FILTER_SPECS['branch_id']!,
      COMMON_FILTER_SPECS['warehouse_id']!,
      COMMON_FILTER_SPECS['category_id']!,
      COMMON_FILTER_SPECS['item_id']!,
      {
        ...COMMON_FILTER_SPECS['movement_type']!,
        options: [
          { value: '', label_ar: 'الكل', label_en: 'All' },
          { value: 'opening', label_ar: 'رصيد افتتاحي', label_en: 'Opening' },
          { value: 'purchase', label_ar: 'مشتريات', label_en: 'Purchase' },
          { value: 'sale_deduction', label_ar: 'خصم بيع', label_en: 'Sale Deduction' },
          { value: 'sale_reversal', label_ar: 'عكس مرتجع', label_en: 'Sale Reversal' },
          { value: 'waste', label_ar: 'هالك', label_en: 'Waste' },
          { value: 'transfer_in', label_ar: 'استلام تحويل', label_en: 'Transfer In' },
          { value: 'transfer_out', label_ar: 'صرف تحويل', label_en: 'Transfer Out' },
          { value: 'reconciliation_adjustment', label_ar: 'تسوية جرد', label_en: 'Stocktake Adjustment' },
        ],
      },
      COMMON_FILTER_SPECS['limit']!,
    ],
  },
  {
    id: 'pos_register',
    kind: 'builtin',
    action_name: 'reports.builtin.posRegister',
    title_ar: 'سجل الكاشير وطرق الدفع',
    title_en: 'POS Register & Payments',
    description_ar: 'تفاصيل الفواتير والورديات وطرق الدفع والخصومات والضريبة والمرتجعات.',
    description_en: 'Shift, cashier, payment method, discount, refund, and VAT audit register.',
    category: 'pos',
    required_plugins: ['nexcore.plugin.nexcash'],
    filters: [
      COMMON_FILTER_SPECS['from_date']!,
      COMMON_FILTER_SPECS['to_date']!,
      COMMON_FILTER_SPECS['branch_id']!,
      COMMON_FILTER_SPECS['payment_method']!,
      COMMON_FILTER_SPECS['order_type']!,
      COMMON_FILTER_SPECS['user_id']!,
      COMMON_FILTER_SPECS['status']!,
      COMMON_FILTER_SPECS['limit']!,
    ],
  },
];

// ============================================================
// 1. reports.catalog.list
// ============================================================
export interface ReportsCatalogListInput {
  branch_id?: string;
  reports_dir?: string;
}

export interface ReportsCatalogListOutput {
  branch_id: string;
  reports: ReportCatalogEntry[];
}

export const reportsCatalogListAction = defineAction<
  ReportsCatalogListInput,
  ReportsCatalogListOutput
>({
  name: 'reports.catalog.list',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description:
    'Lists all visible built-in Layer A reports and saved Developer custom reports filtered by enabled plugins and caller role.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'reports_catalog',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'reports.catalog.list');
    return {
      branch_id: optionalString(obj, 'branch_id'),
      reports_dir: optionalString(obj, 'reports_dir'),
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'GLOBAL';
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, input.branch_id, []);
    const targetBranch = scope.effectiveBranchId === 'all' ? undefined : scope.effectiveBranchId;

    const activePluginCheck = (required: readonly string[]): boolean => {
      if (!targetBranch) {
        const branches = ctx.db
          .prepare('SELECT id FROM branches WHERE is_active = 1')
          .all() as Array<{ id: string }>;
        return required.every((pid) =>
          branches.some((b) => reportsHarness.isPluginEnabled(ctx.db, b.id, pid)),
        );
      }
      return required.every((pid) => reportsHarness.isPluginEnabled(ctx.db, targetBranch, pid));
    };

    const visibleBuiltins = BUILTIN_REPORT_CATALOG.filter((entry) =>
      activePluginCheck(entry.required_plugins),
    );

    const store = new CustomReportStore({
      reportsDir: input.reports_dir ? resolveSafeReportsDir(input.reports_dir) : undefined,
    });
    const visibleCustom = store
      .list()
      .filter((bp) => {
        if (
          ctx.actorType === 'user' &&
          !bp.allowed_roles.includes(scope.roleCode as 'owner' | 'accountant' | 'manager')
        ) {
          return false;
        }
        return activePluginCheck(bp.required_plugins);
      })
      .map(toCustomReportCatalogEntry);

    return {
      branch_id: scope.effectiveBranchId,
      reports: [...visibleBuiltins, ...visibleCustom],
    };
  },
});

// ============================================================
// 2. reports.builtin.balanceSheet
// ============================================================
export interface BalanceSheetInput {
  as_of_date: string;
  branch_id?: string;
}

export interface BalanceSheetOutput extends ReportExecutionResult {
  assets_piasters: number;
  liabilities_piasters: number;
  equity_base_piasters: number;
  unclosed_net_pnl_piasters: number;
  equity_with_pnl_piasters: number;
  variance_piasters: number;
}

export const reportsBalanceSheetAction = defineAction<
  BalanceSheetInput,
  BalanceSheetOutput
>({
  name: 'reports.builtin.balanceSheet',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description: 'ERPNext Layer A Balance Sheet (Assets = Liabilities + Equity + Live Net P&L).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'balance_sheet',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'reports.builtin.balanceSheet');
    return {
      as_of_date: optionalDate(obj, 'as_of_date') ?? todayIso(),
      branch_id: optionalString(obj, 'branch_id'),
    };
  },
  getEntityId(input) {
    return `${input.branch_id ?? 'all'}:${input.as_of_date}`;
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, input.branch_id, ['nexcore.plugin.nexbooks']);
    const branchFilter = scope.effectiveBranchId;

    const rawRows = ctx.db
      .prepare(
        `SELECT a.id AS account_id,
                a.code,
                a.name,
                a.account_type,
                a.system_role,
                COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_piasters ELSE 0 END), 0) AS debit_piasters,
                COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_piasters ELSE 0 END), 0) AS credit_piasters
         FROM accounts a
         LEFT JOIN journal_lines jl ON jl.account_id = a.id
         LEFT JOIN journal_entries je
           ON je.id = jl.journal_entry_id
          AND (? = 'all' OR je.branch_id = ?)
          AND je.entry_date <= ?
         GROUP BY a.id, a.code, a.name, a.account_type, a.system_role
         ORDER BY a.code ASC`,
      )
      .all(branchFilter, branchFilter, input.as_of_date) as Array<{
      account_id: string;
      code: string;
      name: string;
      account_type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
      system_role: string | null;
      debit_piasters: number;
      credit_piasters: number;
    }>;

    let assetsPiasters = 0;
    let liabilitiesPiasters = 0;
    let equityBasePiasters = 0;
    let netRevenuePiasters = 0;
    let netExpensePiasters = 0;

    const rows: Array<Record<string, unknown>> = [];

    for (const r of rawRows) {
      const debit = Number(r.debit_piasters);
      const credit = Number(r.credit_piasters);
      if (r.account_type === 'revenue') {
        netRevenuePiasters += credit - debit;
        continue;
      }
      if (r.account_type === 'expense') {
        netExpensePiasters += debit - credit;
        continue;
      }

      const balance = r.account_type === 'asset' ? debit - credit : credit - debit;
      if (r.account_type === 'asset') {
        assetsPiasters += balance;
      } else if (r.account_type === 'liability') {
        liabilitiesPiasters += balance;
      } else {
        equityBasePiasters += balance;
      }

      if (debit !== 0 || credit !== 0 || balance !== 0) {
        rows.push({
          section: r.account_type,
          account_code: r.code,
          account_name: r.name,
          debit_piasters: debit,
          credit_piasters: credit,
          balance_piasters: balance,
        });
      }
    }

    const unclosedNetPnl = netRevenuePiasters - netExpensePiasters;
    const equityWithPnl = equityBasePiasters + unclosedNetPnl;
    const variance = assetsPiasters - (liabilitiesPiasters + equityWithPnl);

    rows.push({
      section: 'equity',
      account_code: 'PNL',
      account_name: 'صافي الربح / الخسارة الجاري (غير المقفل)',
      debit_piasters: unclosedNetPnl < 0 ? Math.abs(unclosedNetPnl) : 0,
      credit_piasters: unclosedNetPnl > 0 ? unclosedNetPnl : 0,
      balance_piasters: unclosedNetPnl,
    });

    const columns: ReportColumnDescriptor[] = [
      { key: 'section', label_ar: 'التصنيف', label_en: 'Section', format: 'text' },
      { key: 'account_code', label_ar: 'كود الحساب', label_en: 'Code', format: 'text' },
      { key: 'account_name', label_ar: 'اسم الحساب', label_en: 'Account', format: 'text' },
      { key: 'debit_piasters', label_ar: 'مدين', label_en: 'Debit', format: 'currency_piasters' },
      { key: 'credit_piasters', label_ar: 'دائن', label_en: 'Credit', format: 'currency_piasters' },
      { key: 'balance_piasters', label_ar: 'الرصيد', label_en: 'Balance', format: 'currency_piasters' },
    ];

    const kpis: ReportKpiCard[] = [
      { key: 'assets', label_ar: 'إجمالي الأصول', label_en: 'Total Assets', value: assetsPiasters, format: 'currency_piasters' },
      { key: 'liabilities', label_ar: 'إجمالي الالتزامات', label_en: 'Total Liabilities', value: liabilitiesPiasters, format: 'currency_piasters' },
      { key: 'equity_with_pnl', label_ar: 'حقوق الملكية والأرباح', label_en: 'Equity + Net P&L', value: equityWithPnl, format: 'currency_piasters' },
      {
        key: 'variance',
        label_ar: 'فرق الميزانية',
        label_en: 'Variance',
        value: variance,
        format: 'currency_piasters',
        tone: variance === 0 ? 'success' : 'danger',
      },
    ];

    return {
      report_id: 'balance_sheet',
      title_ar: 'الميزانية العمومية',
      title_en: 'Balance Sheet',
      generated_at: new Date().toISOString(),
      applied_filters: { as_of_date: input.as_of_date, branch_id: branchFilter },
      kpis,
      columns,
      rows,
      parity: {
        ok: variance === 0,
        variance_piasters: variance,
        left_label: 'Total Assets',
        left_piasters: assetsPiasters,
        right_label: 'Liabilities + Equity + Net P&L',
        right_piasters: liabilitiesPiasters + equityWithPnl,
      },
      assets_piasters: assetsPiasters,
      liabilities_piasters: liabilitiesPiasters,
      equity_base_piasters: equityBasePiasters,
      unclosed_net_pnl_piasters: unclosedNetPnl,
      equity_with_pnl_piasters: equityWithPnl,
      variance_piasters: variance,
    };
  },
});

// ============================================================
// 3. reports.builtin.glDetail
// ============================================================
export interface GlDetailInput {
  from_date: string;
  to_date: string;
  branch_id?: string;
  account_id?: string;
  account_code?: string;
  party_type?: string;
  party_id?: string;
  reference_type?: string;
  search?: string;
  limit: number;
}

export interface GlDetailOutput extends ReportExecutionResult {
  opening_balance_piasters: number;
  total_debit_piasters: number;
  total_credit_piasters: number;
  closing_balance_piasters: number;
}

export const reportsGlDetailAction = defineAction<GlDetailInput, GlDetailOutput>({
  name: 'reports.builtin.glDetail',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description: 'ERPNext Layer A General Ledger Detail with opening, running, and closing balances.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'journal_lines',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'reports.builtin.glDetail');
    const fromDate = optionalDate(obj, 'from_date') ?? monthStartIso();
    const toDate = optionalDate(obj, 'to_date') ?? todayIso();
    if (fromDate > toDate) {
      throw new Error('from_date must be <= to_date');
    }
    const rawLimit = optionalInt(obj, 'limit') ?? 300;
    return {
      from_date: fromDate,
      to_date: toDate,
      branch_id: optionalString(obj, 'branch_id'),
      account_id: optionalString(obj, 'account_id'),
      account_code: optionalString(obj, 'account_code'),
      party_type: optionalString(obj, 'party_type') === 'all' ? undefined : optionalString(obj, 'party_type'),
      party_id: optionalString(obj, 'party_id'),
      reference_type: optionalString(obj, 'reference_type'),
      search: optionalString(obj, 'search'),
      limit: Math.max(1, Math.min(2000, rawLimit)),
    };
  },
  getEntityId(input) {
    return `${input.branch_id ?? 'all'}:${input.account_id ?? input.account_code ?? 'all'}`;
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, input.branch_id, ['nexcore.plugin.nexbooks']);
    const branchFilter = scope.effectiveBranchId;
    const searchLike = input.search ? `%${input.search.toLowerCase()}%` : null;

    const openingRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS net_opening
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.entry_date < ?
           AND (? = 'all' OR je.branch_id = ?)
           AND (? IS NULL OR jl.account_id = ?)
           AND (? IS NULL OR a.code = ?)
           AND (? IS NULL OR jl.subledger_entity_type = ?)
           AND (? IS NULL OR jl.subledger_entity_id = ?)
           AND (? IS NULL OR je.reference_type = ?)`,
      )
      .get(
        input.from_date,
        branchFilter, branchFilter,
        input.account_id ?? null, input.account_id ?? null,
        input.account_code ?? null, input.account_code ?? null,
        input.party_type ?? null, input.party_type ?? null,
        input.party_id ?? null, input.party_id ?? null,
        input.reference_type ?? null, input.reference_type ?? null,
      ) as { net_opening: number } | undefined;

    const openingBalance = Number(openingRow?.net_opening ?? 0);

    const rawLines = ctx.db
      .prepare(
        `SELECT je.entry_date,
                je.branch_id,
                je.entry_number,
                a.code AS account_code,
                a.name AS account_name,
                je.reference_type,
                je.reference_id,
                jl.subledger_entity_type,
                jl.subledger_entity_id,
                COALESCE(jl.memo, je.description) AS description,
                jl.debit_piasters,
                jl.credit_piasters
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.entry_date >= ?
           AND je.entry_date <= ?
           AND (? = 'all' OR je.branch_id = ?)
           AND (? IS NULL OR jl.account_id = ?)
           AND (? IS NULL OR a.code = ?)
           AND (? IS NULL OR jl.subledger_entity_type = ?)
           AND (? IS NULL OR jl.subledger_entity_id = ?)
           AND (? IS NULL OR je.reference_type = ?)
           AND (? IS NULL OR lower(je.entry_number || ' ' || je.description || ' ' || COALESCE(jl.memo, '') || ' ' || a.name) LIKE ?)
         ORDER BY je.entry_date ASC, je.created_at ASC, je.rowid ASC, jl.rowid ASC
         LIMIT ?`,
      )
      .all(
        input.from_date,
        input.to_date,
        branchFilter, branchFilter,
        input.account_id ?? null, input.account_id ?? null,
        input.account_code ?? null, input.account_code ?? null,
        input.party_type ?? null, input.party_type ?? null,
        input.party_id ?? null, input.party_id ?? null,
        input.reference_type ?? null, input.reference_type ?? null,
        searchLike, searchLike,
        input.limit,
      ) as Array<{
      entry_date: string;
      branch_id: string;
      entry_number: string;
      account_code: string;
      account_name: string;
      reference_type: string;
      reference_id: string;
      subledger_entity_type: string | null;
      subledger_entity_id: string | null;
      description: string;
      debit_piasters: number;
      credit_piasters: number;
    }>;

    let running = openingBalance;
    let totalDebit = 0;
    let totalCredit = 0;

    const rows = rawLines.map((l) => {
      const debit = Number(l.debit_piasters);
      const credit = Number(l.credit_piasters);
      totalDebit += debit;
      totalCredit += credit;
      running += debit - credit;
      return {
        entry_date: l.entry_date,
        branch_id: l.branch_id,
        entry_number: l.entry_number,
        account_code: l.account_code,
        account_name: l.account_name,
        party: l.subledger_entity_id
          ? `${l.subledger_entity_type ?? ''}:${l.subledger_entity_id}`
          : l.reference_type,
        description: l.description,
        debit_piasters: debit,
        credit_piasters: credit,
        running_balance_piasters: running,
      };
    });

    const columns: ReportColumnDescriptor[] = [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'entry_number', label_ar: 'رقم القيد', label_en: 'Journal #', format: 'text' },
      { key: 'account_code', label_ar: 'الكود', label_en: 'Code', format: 'text' },
      { key: 'account_name', label_ar: 'الحساب', label_en: 'Account', format: 'text' },
      { key: 'party', label_ar: 'الطرف / المصدر', label_en: 'Party / Ref', format: 'text' },
      { key: 'description', label_ar: 'البيان', label_en: 'Description', format: 'text' },
      { key: 'debit_piasters', label_ar: 'مدين', label_en: 'Debit', format: 'currency_piasters' },
      { key: 'credit_piasters', label_ar: 'دائن', label_en: 'Credit', format: 'currency_piasters' },
      { key: 'running_balance_piasters', label_ar: 'الرصيد التراكمي', label_en: 'Running Balance', format: 'currency_piasters' },
    ];

    const kpis: ReportKpiCard[] = [
      { key: 'opening', label_ar: 'رصيد أول المدة', label_en: 'Opening Balance', value: openingBalance, format: 'currency_piasters' },
      { key: 'debit', label_ar: 'إجمالي المدين', label_en: 'Total Debit', value: totalDebit, format: 'currency_piasters' },
      { key: 'credit', label_ar: 'إجمالي الدائن', label_en: 'Total Credit', value: totalCredit, format: 'currency_piasters' },
      { key: 'closing', label_ar: 'الرصيد الختامي', label_en: 'Closing Balance', value: running, format: 'currency_piasters' },
    ];

    return {
      report_id: 'gl_detail',
      title_ar: 'كشف الأستاذ العام التفصيلي',
      title_en: 'General Ledger Detail',
      generated_at: new Date().toISOString(),
      applied_filters: {
        from_date: input.from_date,
        to_date: input.to_date,
        branch_id: branchFilter,
        account_id: input.account_id ?? null,
        account_code: input.account_code ?? null,
        party_type: input.party_type ?? null,
        party_id: input.party_id ?? null,
        search: input.search ?? null,
      },
      kpis,
      columns,
      rows,
      opening_balance_piasters: openingBalance,
      total_debit_piasters: totalDebit,
      total_credit_piasters: totalCredit,
      closing_balance_piasters: running,
    };
  },
});

// ============================================================
// 4. reports.builtin.aging
// ============================================================
export interface AgingReportInput {
  as_of_date: string;
  branch_id?: string;
  party_type: 'all' | 'supplier' | 'customer' | 'courier' | 'aggregator';
  party_id?: string;
  only_outstanding: boolean;
}

export interface AgingGlReconciliation {
  ap_subledger_piasters: number;
  ap_gl_piasters: number;
  ap_variance_piasters: number;
  ar_subledger_piasters: number;
  ar_gl_piasters: number;
  ar_variance_piasters: number;
  ok: boolean;
}

export interface AgingReportOutput extends ReportExecutionResult {
  total_outstanding_piasters: number;
  bucket_0_30_piasters: number;
  bucket_31_60_piasters: number;
  bucket_61_90_piasters: number;
  bucket_90_plus_piasters: number;
  gl_reconciliation: AgingGlReconciliation;
}

function diffDaysIso(fromIsoDate: string, toIsoDate: string): number {
  const fromMs = Date.parse(`${fromIsoDate.slice(0, 10)}T00:00:00Z`);
  const toMs = Date.parse(`${toIsoDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  return Math.max(0, Math.floor((toMs - fromMs) / 86_400_000));
}

function addToAgingBucket(
  target: { b0_30: number; b31_60: number; b61_90: number; b90_plus: number },
  ageDays: number,
  amountPiasters: number,
): void {
  if (ageDays <= 30) target.b0_30 += amountPiasters;
  else if (ageDays <= 60) target.b31_60 += amountPiasters;
  else if (ageDays <= 90) target.b61_90 += amountPiasters;
  else target.b90_plus += amountPiasters;
}

function subtractAdvanceFromAgingBuckets(
  target: { b0_30: number; b31_60: number; b61_90: number; b90_plus: number },
  advancePiasters: number,
): void {
  let rem = advancePiasters;
  for (const key of ['b90_plus', 'b61_90', 'b31_60', 'b0_30'] as const) {
    if (rem <= 0) break;
    if (target[key] > 0) {
      const applied = Math.min(target[key], rem);
      target[key] -= applied;
      rem -= applied;
    }
  }
  if (rem > 0) {
    target.b0_30 -= rem;
  }
}

export const reportsAgingAction = defineAction<AgingReportInput, AgingReportOutput>({
  name: 'reports.builtin.aging',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description: 'ERPNext Layer A AR/AP Aging & Party Ledger Summary (0-30 / 31-60 / 61-90 / 90+ days).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'aging',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'reports.builtin.aging');
    const pt = optionalString(obj, 'party_type') ?? 'all';
    if (!['all', 'supplier', 'customer', 'courier', 'aggregator'].includes(pt)) {
      throw new Error("party_type must be 'all', 'supplier', 'customer', 'courier', or 'aggregator'");
    }
    return {
      as_of_date: optionalDate(obj, 'as_of_date') ?? todayIso(),
      branch_id: optionalString(obj, 'branch_id'),
      party_type: pt as AgingReportInput['party_type'],
      party_id: optionalString(obj, 'party_id'),
      only_outstanding: optionalBoolean(obj, 'only_outstanding') ?? true,
    };
  },
  getEntityId(input) {
    return `${input.branch_id ?? 'all'}:${input.party_type}:${input.as_of_date}`;
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, input.branch_id, ['nexcore.plugin.nexbooks']);
    const branchFilter = scope.effectiveBranchId;

    interface PartyAccumulator {
      party_type: string;
      party_id: string;
      party_name: string;
      direction: 'AP' | 'AR';
      total_piasters: number;
      b0_30: number;
      b31_60: number;
      b61_90: number;
      b90_plus: number;
    }

    const partyMap = new Map<string, PartyAccumulator>();
    const ensureAcc = (
      partyType: string,
      partyId: string,
      partyName: string,
      direction: 'AP' | 'AR',
    ): PartyAccumulator => {
      const k = `${partyType}:${partyId}`;
      let entry = partyMap.get(k);
      if (!entry) {
        entry = {
          party_type: partyType,
          party_id: partyId,
          party_name: partyName,
          direction,
          total_piasters: 0,
          b0_30: 0,
          b31_60: 0,
          b61_90: 0,
          b90_plus: 0,
        };
        partyMap.set(k, entry);
      }
      return entry;
    };

    const v26 = isV26SchemaApplied(ctx.db);

    // 1. Suppliers (AP from submitted purchase_invoices minus unallocated payment_entries advances)
    if (input.party_type === 'all' || input.party_type === 'supplier') {
      const supInvoices = ctx.db
        .prepare(
          v26
            ? `SELECT pi.id,
                      pi.supplier_id,
                      s.name AS supplier_name,
                      pi.invoice_date,
                      MAX(0, pi.total_piasters - pi.paid_amount_piasters) +
                        COALESCE((
                          SELECT SUM(per.allocated_piasters)
                          FROM payment_entry_references per
                          JOIN payment_entries pe ON pe.id = per.payment_entry_id
                          WHERE per.reference_type = 'purchase_invoice'
                            AND per.reference_id = pi.id
                            AND pe.docstatus = 1
                            AND pe.posting_date > ?
                        ), 0) AS outstanding_piasters
               FROM purchase_invoices pi
               JOIN suppliers s ON s.id = pi.supplier_id
               WHERE pi.docstatus = 1
                 AND pi.status <> 'reversed'
                 AND pi.invoice_date <= ?
                 AND (? = 'all' OR pi.branch_id = ?)
                 AND (? IS NULL OR pi.supplier_id = ?)`
            : `SELECT pi.id,
                      pi.supplier_id,
                      s.name AS supplier_name,
                      pi.invoice_date,
                      MAX(0, pi.total_piasters - pi.paid_amount_piasters) AS outstanding_piasters
               FROM purchase_invoices pi
               JOIN suppliers s ON s.id = pi.supplier_id
               WHERE pi.status IN ('posted', 'partially_paid')
                 AND pi.invoice_date <= ?
                 AND (? = 'all' OR pi.branch_id = ?)
                 AND (? IS NULL OR pi.supplier_id = ?)`,
        )
        .all(
          ...(v26
            ? [
                input.as_of_date,
                input.as_of_date,
                branchFilter,
                branchFilter,
                input.party_id ?? null,
                input.party_id ?? null,
              ]
            : [
                input.as_of_date,
                branchFilter,
                branchFilter,
                input.party_id ?? null,
                input.party_id ?? null,
              ]),
        ) as Array<{
        id: string;
        supplier_id: string;
        supplier_name: string;
        invoice_date: string;
        outstanding_piasters: number;
      }>;

      for (const inv of supInvoices) {
        const amt = Number(inv.outstanding_piasters);
        if (input.only_outstanding && amt <= 0) continue;
        const acc = ensureAcc('supplier', inv.supplier_id, inv.supplier_name, 'AP');
        acc.total_piasters += amt;
        addToAgingBucket(acc, diffDaysIso(inv.invoice_date, input.as_of_date), amt);
      }

      if (isV27SchemaApplied(ctx.db)) {
        const supBills = ctx.db
          .prepare(
            `SELECT sb.id,
                    sb.supplier_id,
                    s.name AS supplier_name,
                    sb.bill_date,
                    MAX(0, sb.total_piasters - sb.paid_amount_piasters) +
                      COALESCE((
                        SELECT SUM(sbpa.allocated_piasters)
                        FROM supplier_bill_payment_allocations sbpa
                        JOIN payment_entries pe ON pe.id = sbpa.payment_entry_id
                        WHERE sbpa.supplier_bill_id = sb.id
                          AND pe.docstatus = 1
                          AND pe.posting_date > ?
                      ), 0) AS outstanding_piasters
             FROM supplier_bills sb
             JOIN suppliers s ON s.id = sb.supplier_id
             WHERE sb.docstatus = 1
               AND sb.status <> 'cancelled'
               AND sb.bill_date <= ?
               AND (? = 'all' OR sb.branch_id = ?)
               AND (? IS NULL OR sb.supplier_id = ?)`,
          )
          .all(
            input.as_of_date,
            input.as_of_date,
            branchFilter,
            branchFilter,
            input.party_id ?? null,
            input.party_id ?? null,
          ) as Array<{
          id: string;
          supplier_id: string;
          supplier_name: string;
          bill_date: string;
          outstanding_piasters: number;
        }>;

        for (const bill of supBills) {
          const amt = Number(bill.outstanding_piasters);
          if (input.only_outstanding && amt <= 0) continue;
          const acc = ensureAcc('supplier', bill.supplier_id, bill.supplier_name, 'AP');
          acc.total_piasters += amt;
          addToAgingBucket(acc, diffDaysIso(bill.bill_date, input.as_of_date), amt);
        }
      }

      if (v26) {
        const supAdvances = ctx.db
          .prepare(
            `SELECT pe.party_id AS supplier_id,
                    COALESCE(s.name, pe.party_id) AS supplier_name,
                    pe.unallocated_amount_piasters
             FROM payment_entries pe
             LEFT JOIN suppliers s ON s.id = pe.party_id
             WHERE pe.docstatus = 1
               AND pe.payment_type = 'pay'
               AND pe.party_type = 'supplier'
               AND pe.unallocated_amount_piasters > 0
               AND pe.posting_date <= ?
               AND (? = 'all' OR pe.branch_id = ?)
               AND (? IS NULL OR pe.party_id = ?)`,
          )
          .all(
            input.as_of_date,
            branchFilter,
            branchFilter,
            input.party_id ?? null,
            input.party_id ?? null,
          ) as Array<{
          supplier_id: string;
          supplier_name: string;
          unallocated_amount_piasters: number;
        }>;

        for (const adv of supAdvances) {
          const unalloc = Number(adv.unallocated_amount_piasters);
          if (unalloc <= 0) continue;
          const acc = ensureAcc('supplier', adv.supplier_id, adv.supplier_name, 'AP');
          acc.total_piasters -= unalloc;
          subtractAdvanceFromAgingBuckets(acc, unalloc);
        }
      }
    }

    // 2. Customers (AR from acc_1140 subledger with FIFO offset of credits against oldest debits)
    if (input.party_type === 'all' || input.party_type === 'customer') {
      const custLines = ctx.db
        .prepare(
          `SELECT jl.subledger_entity_id AS customer_id,
                  COALESCE(c.name, jl.subledger_entity_id) AS customer_name,
                  je.entry_date,
                  jl.debit_piasters,
                  jl.credit_piasters
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.journal_entry_id
           JOIN accounts a ON a.id = jl.account_id
           LEFT JOIN customers c ON c.id = jl.subledger_entity_id
           WHERE a.system_role = 'customer_receivable'
             AND jl.subledger_entity_type = 'customer'
             AND jl.subledger_entity_id IS NOT NULL
             AND je.entry_date <= ?
             AND (? = 'all' OR je.branch_id = ?)
             AND (? IS NULL OR jl.subledger_entity_id = ?)
           ORDER BY je.entry_date ASC, jl.rowid ASC`,
        )
        .all(
          input.as_of_date,
          branchFilter, branchFilter,
          input.party_id ?? null, input.party_id ?? null,
        ) as Array<{
        customer_id: string;
        customer_name: string;
        entry_date: string;
        debit_piasters: number;
        credit_piasters: number;
      }>;

      const byCustomer = new Map<
        string,
        { name: string; debits: Array<{ date: string; remaining: number }>; credits: number }
      >();
      for (const l of custLines) {
        const entry = byCustomer.get(l.customer_id) ?? {
          name: l.customer_name,
          debits: [],
          credits: 0,
        };
        if (Number(l.debit_piasters) > 0) {
          entry.debits.push({ date: l.entry_date, remaining: Number(l.debit_piasters) });
        }
        if (Number(l.credit_piasters) > 0) {
          entry.credits += Number(l.credit_piasters);
        }
        byCustomer.set(l.customer_id, entry);
      }

      for (const [custId, data] of byCustomer.entries()) {
        let creditLeft = data.credits;
        for (const deb of data.debits) {
          if (creditLeft <= 0) break;
          const applied = Math.min(creditLeft, deb.remaining);
          deb.remaining -= applied;
          creditLeft -= applied;
        }
        const netOutstanding = data.debits.reduce((s, d) => s + d.remaining, 0) - creditLeft;
        if (input.only_outstanding && netOutstanding === 0) continue;
        const acc = ensureAcc('customer', custId, data.name, 'AR');
        acc.total_piasters += netOutstanding;
        for (const deb of data.debits) {
          if (deb.remaining > 0) {
            addToAgingBucket(acc, diffDaysIso(deb.date, input.as_of_date), deb.remaining);
          }
        }
        if (creditLeft > 0) {
          acc.b0_30 -= creditLeft;
        }
      }
    }

    // 3. Couriers (AR COD Custody from driver_custody joined to shifts)
    if (input.party_type === 'all' || input.party_type === 'courier') {
      const custodyRows = ctx.db
        .prepare(
          `SELECT dc.courier_user_id,
                  u.name AS courier_name,
                  substr(dc.assigned_at, 1, 10) AS assigned_date,
                  dc.amount_piasters
           FROM driver_custody dc
           JOIN shifts s ON s.id = dc.shift_id
           JOIN users u ON u.id = dc.courier_user_id
           WHERE dc.handed_over_at IS NULL
             AND substr(dc.assigned_at, 1, 10) <= ?
             AND (? = 'all' OR s.branch_id = ?)
             AND (? IS NULL OR dc.courier_user_id = ?)`,
        )
        .all(
          input.as_of_date,
          branchFilter, branchFilter,
          input.party_id ?? null, input.party_id ?? null,
        ) as Array<{
        courier_user_id: string;
        courier_name: string;
        assigned_date: string;
        amount_piasters: number;
      }>;

      for (const cr of custodyRows) {
        const amt = Number(cr.amount_piasters);
        if (amt <= 0) continue;
        const acc = ensureAcc('courier', cr.courier_user_id, cr.courier_name, 'AR');
        acc.total_piasters += amt;
        addToAgingBucket(acc, diffDaysIso(cr.assigned_date, input.as_of_date), amt);
      }
    }

    // 4. Aggregators (AR derived from aggregator_app payments minus matched aggregator_settlements; compliant with ddl.ts)
    if (input.party_type === 'all' || input.party_type === 'aggregator') {
      const aggPayments = ctx.db
        .prepare(
          `SELECT COALESCE(op.aggregator_name, o.aggregator_name, 'aggregator') AS agg_name,
                  substr(op.created_at, 1, 10) AS entry_date,
                  op.amount_piasters
           FROM order_payments op
           JOIN orders o ON o.id = op.order_id
           WHERE op.payment_method = 'aggregator_app'
             AND op.payment_kind = 'sale'
             AND op.settlement_status <> 'settled'
             AND substr(op.created_at, 1, 10) <= ?
             AND (? = 'all' OR o.branch_id = ?)
             AND (? IS NULL OR COALESCE(op.aggregator_name, o.aggregator_name) = ?)`,
        )
        .all(
          input.as_of_date,
          branchFilter, branchFilter,
          input.party_id ?? null, input.party_id ?? null,
        ) as Array<{ agg_name: string; entry_date: string; amount_piasters: number }>;

      const settledTotals = ctx.db
        .prepare(
          `SELECT aggregator_name AS agg_name,
                  COALESCE(SUM(gross_piasters), 0) AS settled_gross_piasters
           FROM aggregator_settlements
           WHERE status = 'matched'
             AND period_end <= ?
             AND (? = 'all' OR branch_id = ?)
             AND (? IS NULL OR aggregator_name = ?)
           GROUP BY aggregator_name`,
        )
        .all(
          input.as_of_date,
          branchFilter, branchFilter,
          input.party_id ?? null, input.party_id ?? null,
        ) as Array<{ agg_name: string; settled_gross_piasters: number }>;

      const settledByAgg = new Map(
        settledTotals.map((s) => [s.agg_name, Number(s.settled_gross_piasters)]),
      );

      for (const ap of aggPayments) {
        let amt = Number(ap.amount_piasters);
        const settledCredit = settledByAgg.get(ap.agg_name) ?? 0;
        if (settledCredit > 0) {
          const applied = Math.min(settledCredit, amt);
          amt -= applied;
          settledByAgg.set(ap.agg_name, settledCredit - applied);
        }
        if (input.only_outstanding && amt <= 0) continue;
        const acc = ensureAcc('aggregator', ap.agg_name, ap.agg_name, 'AR');
        acc.total_piasters += amt;
        addToAgingBucket(acc, diffDaysIso(ap.entry_date, input.as_of_date), amt);
      }
    }

    const rows = Array.from(partyMap.values())
      .filter((acc) => (!input.only_outstanding ? true : acc.total_piasters !== 0))
      .map((acc) => ({
        party_type: acc.party_type,
        party_id: acc.party_id,
        party_name: acc.party_name,
        direction: acc.direction,
        bucket_0_30_piasters: acc.b0_30,
        bucket_31_60_piasters: acc.b31_60,
        bucket_61_90_piasters: acc.b61_90,
        bucket_90_plus_piasters: acc.b90_plus,
        total_piasters: acc.total_piasters,
      }))
      .sort((a, b) => b.total_piasters - a.total_piasters);

    // 5. Read-only GL Reconciliation for AP (2010) and AR (1140)
    const supplierScopePartyId = input.party_type === 'supplier' ? (input.party_id ?? null) : null;
    const customerScopePartyId = input.party_type === 'customer' ? (input.party_id ?? null) : null;

    const apInvRow = ctx.db
      .prepare(
        v26
          ? `SELECT COALESCE(SUM(
               MAX(0, pi.total_piasters - pi.paid_amount_piasters) +
               COALESCE((
                 SELECT SUM(per.allocated_piasters)
                 FROM payment_entry_references per
                 JOIN payment_entries pe ON pe.id = per.payment_entry_id
                 WHERE per.reference_type = 'purchase_invoice'
                   AND per.reference_id = pi.id
                   AND pe.docstatus = 1
                   AND pe.posting_date > ?
               ), 0)
             ), 0) AS open_ap
             FROM purchase_invoices pi
             WHERE pi.docstatus = 1
               AND pi.status <> 'reversed'
               AND pi.invoice_date <= ?
               AND (? = 'all' OR pi.branch_id = ?)
               AND (? IS NULL OR pi.supplier_id = ?)`
          : `SELECT COALESCE(SUM(MAX(0, pi.total_piasters - pi.paid_amount_piasters)), 0) AS open_ap
             FROM purchase_invoices pi
             WHERE pi.status IN ('posted', 'partially_paid')
               AND pi.invoice_date <= ?
               AND (? = 'all' OR pi.branch_id = ?)
               AND (? IS NULL OR pi.supplier_id = ?)`,
      )
      .get(
        ...(v26
          ? [
              input.as_of_date,
              input.as_of_date,
              branchFilter,
              branchFilter,
              supplierScopePartyId,
              supplierScopePartyId,
            ]
          : [
              input.as_of_date,
              branchFilter,
              branchFilter,
              supplierScopePartyId,
              supplierScopePartyId,
            ]),
      ) as { open_ap: number } | undefined;

    const apAdvRow = v26
      ? (ctx.db
          .prepare(
            `SELECT COALESCE(SUM(pe.unallocated_amount_piasters), 0) AS adv_ap
             FROM payment_entries pe
             WHERE pe.docstatus = 1
               AND pe.payment_type = 'pay'
               AND pe.party_type = 'supplier'
               AND pe.posting_date <= ?
               AND (? = 'all' OR pe.branch_id = ?)
               AND (? IS NULL OR pe.party_id = ?)`,
          )
          .get(
            input.as_of_date,
            branchFilter,
            branchFilter,
            supplierScopePartyId,
            supplierScopePartyId,
          ) as { adv_ap: number } | undefined)
      : undefined;

    const apGlRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.credit_piasters - jl.debit_piasters), 0) AS gl_ap
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE a.system_role = 'supplier_payable'
           AND je.entry_date <= ?
           AND (? = 'all' OR je.branch_id = ?)
           AND (? IS NULL OR jl.subledger_entity_id = ?)`,
      )
      .get(
        input.as_of_date,
        branchFilter,
        branchFilter,
        supplierScopePartyId,
        supplierScopePartyId,
      ) as { gl_ap: number } | undefined;

    const arOrdRow = ctx.db
      .prepare(
        v26
          ? `SELECT COALESCE(SUM(
               o.amount_due_piasters +
               COALESCE((
                 SELECT SUM(per.allocated_piasters)
                 FROM payment_entry_references per
                 JOIN payment_entries pe ON pe.id = per.payment_entry_id
                 WHERE per.reference_type = 'sales_order'
                   AND per.reference_id = o.id
                   AND pe.docstatus = 1
                   AND pe.posting_date > ?
               ), 0)
             ), 0) AS open_ar
             FROM orders o
             WHERE o.status IN ('partially_paid', 'completed', 'out_with_courier')
               AND substr(o.created_at, 1, 10) <= ?
               AND (? = 'all' OR o.branch_id = ?)
               AND (? IS NULL OR o.customer_id = ?)`
          : `SELECT COALESCE(SUM(o.amount_due_piasters), 0) AS open_ar
             FROM orders o
             WHERE o.status = 'partially_paid'
               AND o.amount_due_piasters > 0
               AND substr(o.created_at, 1, 10) <= ?
               AND (? = 'all' OR o.branch_id = ?)
               AND (? IS NULL OR o.customer_id = ?)`,
      )
      .get(
        ...(v26
          ? [
              input.as_of_date,
              input.as_of_date,
              branchFilter,
              branchFilter,
              customerScopePartyId,
              customerScopePartyId,
            ]
          : [
              input.as_of_date,
              branchFilter,
              branchFilter,
              customerScopePartyId,
              customerScopePartyId,
            ]),
      ) as { open_ar: number } | undefined;

    const arAdvRow = v26
      ? (ctx.db
          .prepare(
            `SELECT COALESCE(SUM(pe.unallocated_amount_piasters), 0) AS adv_ar
             FROM payment_entries pe
             WHERE pe.docstatus = 1
               AND pe.payment_type = 'receive'
               AND pe.party_type = 'customer'
               AND pe.posting_date <= ?
               AND (? = 'all' OR pe.branch_id = ?)
               AND (? IS NULL OR pe.party_id = ?)`,
          )
          .get(
            input.as_of_date,
            branchFilter,
            branchFilter,
            customerScopePartyId,
            customerScopePartyId,
          ) as { adv_ar: number } | undefined)
      : undefined;

    const arGlRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS gl_ar
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE a.system_role = 'customer_receivable'
           AND je.entry_date <= ?
           AND (? = 'all' OR je.branch_id = ?)
           AND (? IS NULL OR jl.subledger_entity_id = ?)`,
      )
      .get(
        input.as_of_date,
        branchFilter,
        branchFilter,
        customerScopePartyId,
        customerScopePartyId,
      ) as { gl_ar: number } | undefined;

    const apBillsRow = isV27SchemaApplied(ctx.db)
      ? (ctx.db
          .prepare(
            `SELECT COALESCE(SUM(
               MAX(0, sb.total_piasters - sb.paid_amount_piasters) +
               COALESCE((
                 SELECT SUM(sbpa.allocated_piasters)
                 FROM supplier_bill_payment_allocations sbpa
                 JOIN payment_entries pe ON pe.id = sbpa.payment_entry_id
                 WHERE sbpa.supplier_bill_id = sb.id
                   AND pe.docstatus = 1
                   AND pe.posting_date > ?
               ), 0)
             ), 0) AS open_bills_ap
             FROM supplier_bills sb
             WHERE sb.docstatus = 1
               AND sb.status <> 'cancelled'
               AND sb.bill_date <= ?
               AND (? = 'all' OR sb.branch_id = ?)
               AND (? IS NULL OR sb.supplier_id = ?)`,
          )
          .get(
            input.as_of_date,
            input.as_of_date,
            branchFilter,
            branchFilter,
            supplierScopePartyId,
            supplierScopePartyId,
          ) as { open_bills_ap: number } | undefined)
      : undefined;

    const apSubledgerPiasters =
      Number(apInvRow?.open_ap ?? 0) +
      Number(apBillsRow?.open_bills_ap ?? 0) -
      Number(apAdvRow?.adv_ap ?? 0);
    const apGlPiasters = Number(apGlRow?.gl_ap ?? 0);
    const apVariancePiasters = apSubledgerPiasters - apGlPiasters;

    const arSubledgerPiasters = Number(arOrdRow?.open_ar ?? 0) - Number(arAdvRow?.adv_ar ?? 0);
    const arGlPiasters = Number(arGlRow?.gl_ar ?? 0);
    const arVariancePiasters = arSubledgerPiasters - arGlPiasters;

    const glReconciliation: AgingGlReconciliation = {
      ap_subledger_piasters: apSubledgerPiasters,
      ap_gl_piasters: apGlPiasters,
      ap_variance_piasters: apVariancePiasters,
      ar_subledger_piasters: arSubledgerPiasters,
      ar_gl_piasters: arGlPiasters,
      ar_variance_piasters: arVariancePiasters,
      ok: apVariancePiasters === 0 && arVariancePiasters === 0,
    };

    const b0 = rows.reduce((s, r) => s + r.bucket_0_30_piasters, 0);
    const b31 = rows.reduce((s, r) => s + r.bucket_31_60_piasters, 0);
    const b61 = rows.reduce((s, r) => s + r.bucket_61_90_piasters, 0);
    const b90 = rows.reduce((s, r) => s + r.bucket_90_plus_piasters, 0);
    const totalOutstanding = rows.reduce((s, r) => s + r.total_piasters, 0);

    const columns: ReportColumnDescriptor[] = [
      { key: 'party_type', label_ar: 'النوع', label_en: 'Type', format: 'text' },
      { key: 'party_name', label_ar: 'الاسم', label_en: 'Party', format: 'text' },
      { key: 'direction', label_ar: 'مدين/دائن', label_en: 'AR/AP', format: 'text' },
      { key: 'bucket_0_30_piasters', label_ar: '0-30 يوم', label_en: '0-30d', format: 'currency_piasters' },
      { key: 'bucket_31_60_piasters', label_ar: '31-60 يوم', label_en: '31-60d', format: 'currency_piasters' },
      { key: 'bucket_61_90_piasters', label_ar: '61-90 يوم', label_en: '61-90d', format: 'currency_piasters' },
      { key: 'bucket_90_plus_piasters', label_ar: '+90 يوم', label_en: '90+d', format: 'currency_piasters' },
      { key: 'total_piasters', label_ar: 'الإجمالي', label_en: 'Total', format: 'currency_piasters' },
    ];

    const kpis: ReportKpiCard[] = [
      { key: 'total', label_ar: 'إجمالي المستحقات', label_en: 'Total Outstanding', value: totalOutstanding, format: 'currency_piasters' },
      { key: 'b0_30', label_ar: '0-30 يوم', label_en: '0-30 Days', value: b0, format: 'currency_piasters' },
      { key: 'b31_60', label_ar: '31-60 يوم', label_en: '31-60 Days', value: b31, format: 'currency_piasters' },
      { key: 'b90_plus', label_ar: 'متأخر +90 يوم', label_en: '90+ Days', value: b90, format: 'currency_piasters', tone: b90 > 0 ? 'warning' : 'success' },
    ];

    return {
      report_id: 'ar_ap_aging',
      title_ar: 'أعمار الديون وكشف الأطراف',
      title_en: 'AR/AP Aging & Parties',
      generated_at: new Date().toISOString(),
      applied_filters: {
        as_of_date: input.as_of_date,
        branch_id: branchFilter,
        party_type: input.party_type,
        party_id: input.party_id ?? null,
        only_outstanding: input.only_outstanding,
      },
      kpis,
      columns,
      rows,
      total_outstanding_piasters: totalOutstanding,
      bucket_0_30_piasters: b0,
      bucket_31_60_piasters: b31,
      bucket_61_90_piasters: b61,
      bucket_90_plus_piasters: b90,
      gl_reconciliation: glReconciliation,
    };
  },
});

// ============================================================
// 5. reports.builtin.grossProfit
// ============================================================
export interface GrossProfitInput {
  from_date: string;
  to_date: string;
  branch_id?: string;
  category_id?: string;
  item_id?: string;
  group_by: 'item' | 'category' | 'branch' | 'day';
  sort_by: 'gross_profit_piasters' | 'revenue_piasters' | 'margin_bps' | 'qty';
  sort_dir: 'asc' | 'desc';
  limit: number;
}

export interface GrossProfitOutput extends ReportExecutionResult {
  total_revenue_piasters: number;
  total_cogs_piasters: number;
  total_gross_profit_piasters: number;
  overall_margin_bps: number;
}

export const reportsGrossProfitAction = defineAction<GrossProfitInput, GrossProfitOutput>({
  name: 'reports.builtin.grossProfit',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description: 'ERPNext Layer A Gross Profit & Item-Wise Margin Report.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'gross_profit',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'reports.builtin.grossProfit');
    const fromDate = optionalDate(obj, 'from_date') ?? monthStartIso();
    const toDate = optionalDate(obj, 'to_date') ?? todayIso();
    if (fromDate > toDate) throw new Error('from_date must be <= to_date');

    const groupBy = optionalString(obj, 'group_by') ?? 'item';
    if (!['item', 'category', 'branch', 'day'].includes(groupBy)) {
      throw new Error("group_by must be 'item', 'category', 'branch', or 'day'");
    }
    const sortBy = optionalString(obj, 'sort_by') ?? 'gross_profit_piasters';
    if (!['gross_profit_piasters', 'revenue_piasters', 'margin_bps', 'qty'].includes(sortBy)) {
      throw new Error("sort_by must be 'gross_profit_piasters', 'revenue_piasters', 'margin_bps', or 'qty'");
    }
    const sortDir = optionalString(obj, 'sort_dir') === 'asc' ? 'asc' : 'desc';
    const rawLimit = optionalInt(obj, 'limit') ?? 300;
    return {
      from_date: fromDate,
      to_date: toDate,
      branch_id: optionalString(obj, 'branch_id'),
      category_id: optionalString(obj, 'category_id'),
      item_id: optionalString(obj, 'item_id'),
      group_by: groupBy as GrossProfitInput['group_by'],
      sort_by: sortBy as GrossProfitInput['sort_by'],
      sort_dir: sortDir,
      limit: Math.max(1, Math.min(2000, rawLimit)),
    };
  },
  getEntityId(input) {
    return `${input.branch_id ?? 'all'}:${input.group_by}:${input.from_date}_${input.to_date}`;
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, input.branch_id, [
      'nexcore.plugin.nexbooks',
      'nexcore.plugin.nexcash',
    ]);
    const branchFilter = scope.effectiveBranchId;

    const lineRows = ctx.db
      .prepare(
        `SELECT substr(o.created_at, 1, 10) AS entry_date,
                o.branch_id,
                b.name AS branch_name,
                oi.item_id,
                i.sku AS item_sku,
                i.name AS item_name,
                i.category_id,
                c.name AS category_name,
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
           AND substr(o.created_at, 1, 10) >= ?
           AND substr(o.created_at, 1, 10) <= ?
           AND (? = 'all' OR o.branch_id = ?)
           AND (? IS NULL OR i.category_id = ?)
           AND (? IS NULL OR oi.item_id = ?)`,
      )
      .all(
        input.from_date,
        input.to_date,
        branchFilter, branchFilter,
        input.category_id ?? null, input.category_id ?? null,
        input.item_id ?? null, input.item_id ?? null,
      ) as Array<{
      entry_date: string;
      branch_id: string;
      branch_name: string;
      item_id: string;
      item_sku: string;
      item_name: string;
      category_id: string;
      category_name: string;
      quantity: number;
      line_total_piasters: number;
      vat_applicable: number;
      tax_rate_bps: number;
      price_includes_tax: number;
      order_subtotal_piasters: number;
      order_discount_piasters: number;
      line_food_cost_milli_piasters: number;
    }>;

    interface MarginBucket {
      group_key: string;
      group_label: string;
      secondary_label: string;
      qty: number;
      revenue_piasters: number;
      cogs_piasters: number;
    }

    const buckets = new Map<string, MarginBucket>();
    for (const r of lineRows) {
      const exVatBeforeDisc =
        r.price_includes_tax === 1 && r.vat_applicable === 1 && r.tax_rate_bps > 0
          ? Math.round((r.line_total_piasters * 10000) / (10000 + r.tax_rate_bps))
          : r.line_total_piasters;
      const proratedDiscount =
        r.order_discount_piasters > 0 && r.order_subtotal_piasters > 0
          ? Math.round((r.order_discount_piasters * exVatBeforeDisc) / r.order_subtotal_piasters)
          : 0;
      const netRev = Math.max(0, exVatBeforeDisc - proratedDiscount);
      const cogs = Math.round(Number(r.line_food_cost_milli_piasters) / 1000);

      let gk = r.item_id;
      let gl = r.item_name;
      let sec = `${r.item_sku} · ${r.category_name}`;
      if (input.group_by === 'category') {
        gk = r.category_id;
        gl = r.category_name;
        sec = '';
      } else if (input.group_by === 'branch') {
        gk = r.branch_id;
        gl = r.branch_name;
        sec = r.branch_id;
      } else if (input.group_by === 'day') {
        gk = r.entry_date;
        gl = r.entry_date;
        sec = '';
      }

      const existing = buckets.get(gk) ?? {
        group_key: gk,
        group_label: gl,
        secondary_label: sec,
        qty: 0,
        revenue_piasters: 0,
        cogs_piasters: 0,
      };
      existing.qty += Number(r.quantity);
      existing.revenue_piasters += netRev;
      existing.cogs_piasters += cogs;
      buckets.set(gk, existing);
    }

    const totalRevenue = Array.from(buckets.values()).reduce((s, b) => s + b.revenue_piasters, 0);
    const totalCogs = Array.from(buckets.values()).reduce((s, b) => s + b.cogs_piasters, 0);
    const totalGrossProfit = totalRevenue - totalCogs;
    const overallMarginBps =
      totalRevenue > 0 ? Math.round((totalGrossProfit * 10000) / totalRevenue) : 0;

    const computedRows = Array.from(buckets.values()).map((b) => {
      const gp = b.revenue_piasters - b.cogs_piasters;
      const marginBps = b.revenue_piasters > 0 ? Math.round((gp * 10000) / b.revenue_piasters) : 0;
      const shareBps =
        totalGrossProfit !== 0 ? Math.round((gp * 10000) / Math.abs(totalGrossProfit)) : 0;
      return {
        group_key: b.group_key,
        group_label: b.group_label,
        secondary_label: b.secondary_label,
        qty: b.qty,
        revenue_piasters: b.revenue_piasters,
        cogs_piasters: b.cogs_piasters,
        gross_profit_piasters: gp,
        margin_bps: marginBps,
        profit_share_bps: shareBps,
      };
    });

    computedRows.sort((a, b) => {
      const av = Number(a[input.sort_by] ?? 0);
      const bv = Number(b[input.sort_by] ?? 0);
      return input.sort_dir === 'asc' ? av - bv : bv - av;
    });

    const rows = computedRows.slice(0, input.limit);

    const columns: ReportColumnDescriptor[] = [
      { key: 'group_label', label_ar: 'البند', label_en: 'Group', format: 'text' },
      { key: 'secondary_label', label_ar: 'التصنيف / الكود', label_en: 'Detail', format: 'text' },
      { key: 'qty', label_ar: 'الكمية', label_en: 'Qty', format: 'integer' },
      { key: 'revenue_piasters', label_ar: 'صافي المبيعات', label_en: 'Net Sales', format: 'currency_piasters' },
      { key: 'cogs_piasters', label_ar: 'التكلفة', label_en: 'COGS', format: 'currency_piasters' },
      { key: 'gross_profit_piasters', label_ar: 'مجمل الربح', label_en: 'Gross Profit', format: 'currency_piasters' },
      { key: 'margin_bps', label_ar: 'هامش الربح %', label_en: 'Margin %', format: 'bps_percent' },
      { key: 'profit_share_bps', label_ar: 'المساهمة %', label_en: 'Share %', format: 'bps_percent' },
    ];

    const kpis: ReportKpiCard[] = [
      { key: 'revenue', label_ar: 'صافي المبيعات (بدون ضريبة)', label_en: 'Ex-VAT Net Sales', value: totalRevenue, format: 'currency_piasters' },
      { key: 'cogs', label_ar: 'تكلفة البضاعة المباعة', label_en: 'COGS', value: totalCogs, format: 'currency_piasters' },
      { key: 'gross_profit', label_ar: 'مجمل الربح (قبل المصاريف)', label_en: 'Gross Profit (Ex-VAT Net - COGS)', value: totalGrossProfit, format: 'currency_piasters', tone: totalGrossProfit >= 0 ? 'success' : 'danger' },
      { key: 'margin', label_ar: 'متوسط هامش الربح', label_en: 'Gross Margin %', value: overallMarginBps, format: 'bps_percent' },
    ];

    return {
      report_id: 'gross_profit',
      title_ar: 'ربحية الأصناف والهامش',
      title_en: 'Gross Profit & Margins',
      generated_at: new Date().toISOString(),
      applied_filters: {
        from_date: input.from_date,
        to_date: input.to_date,
        branch_id: branchFilter,
        category_id: input.category_id ?? null,
        item_id: input.item_id ?? null,
        group_by: input.group_by,
        sort_by: input.sort_by,
        sort_dir: input.sort_dir,
      },
      kpis,
      columns,
      rows,
      total_revenue_piasters: totalRevenue,
      total_cogs_piasters: totalCogs,
      total_gross_profit_piasters: totalGrossProfit,
      overall_margin_bps: overallMarginBps,
    };
  },
});

// ============================================================
// 6. reports.builtin.stockLedger (with 0-piaster Stock-vs-GL Parity on acc_1210)
// ============================================================
export interface StockLedgerInput {
  from_date: string;
  to_date: string;
  branch_id?: string;
  warehouse_id?: string;
  category_id?: string;
  item_id?: string;
  movement_type?: string;
  limit: number;
}

export interface StockLedgerOutput extends ReportExecutionResult {
  stock_ledger_valuation_piasters: number;
  projected_avg_valuation_piasters: number;
  gl_inventory_asset_piasters: number;
  variance_piasters: number;
}

export const reportsStockLedgerAction = defineAction<StockLedgerInput, StockLedgerOutput>({
  name: 'reports.builtin.stockLedger',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description:
    'ERPNext Layer A Stock Ledger & continuous 0-piaster Stock-vs-GL parity verification on acc_1210.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'stock_movements',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'reports.builtin.stockLedger');
    const fromDate = optionalDate(obj, 'from_date') ?? monthStartIso();
    const toDate = optionalDate(obj, 'to_date') ?? todayIso();
    if (fromDate > toDate) throw new Error('from_date must be <= to_date');
    const rawLimit = optionalInt(obj, 'limit') ?? 300;
    return {
      from_date: fromDate,
      to_date: toDate,
      branch_id: optionalString(obj, 'branch_id'),
      warehouse_id: optionalString(obj, 'warehouse_id'),
      category_id: optionalString(obj, 'category_id'),
      item_id: optionalString(obj, 'item_id'),
      movement_type: optionalString(obj, 'movement_type'),
      limit: Math.max(1, Math.min(2000, rawLimit)),
    };
  },
  getEntityId(input) {
    return `${input.branch_id ?? 'all'}:${input.warehouse_id ?? 'all'}`;
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, input.branch_id, ['nexcore.plugin.nexstock']);
    const branchFilter = scope.effectiveBranchId;

    // 1. Live Stock-vs-GL Parity check across entire filtered branch(es) against acc_1210 (inventory_asset)
    const stockParityRes = computeStockVsGlParity(ctx.db, { branchId: branchFilter });
    const stockLedgerValuation = stockParityRes.stock_valuation_piasters;
    const projectedAvgValuation = stockParityRes.projected_avg_valuation_piasters;
    const glInventoryAsset = stockParityRes.gl_inventory_asset_piasters;
    const variance = stockParityRes.variance_piasters;

    // 2. Chronological stock ledger rows with running qty per item+warehouse
    const movementRows = ctx.db
      .prepare(
        `SELECT substr(sm.created_at, 1, 10) AS entry_date,
                sm.created_at,
                w.branch_id,
                sm.warehouse_id,
                w.name AS warehouse_name,
                sm.item_id,
                i.sku AS item_sku,
                i.name AS item_name,
                sm.movement_type,
                sm.quantity_delta_base_units,
                sm.unit_cost_milli_piasters,
                sm.cost_piasters_total,
                sm.reference_type,
                sm.reference_id
         FROM stock_movements sm
         JOIN warehouses w ON w.id = sm.warehouse_id
         JOIN items i ON i.id = sm.item_id
         WHERE substr(sm.created_at, 1, 10) >= ?
           AND substr(sm.created_at, 1, 10) <= ?
           AND (? = 'all' OR w.branch_id = ?)
           AND (? IS NULL OR sm.warehouse_id = ?)
           AND (? IS NULL OR i.category_id = ?)
           AND (? IS NULL OR sm.item_id = ?)
           AND (? IS NULL OR sm.movement_type = ?)
         ORDER BY sm.created_at ASC, sm.rowid ASC
         LIMIT ?`,
      )
      .all(
        input.from_date,
        input.to_date,
        branchFilter, branchFilter,
        input.warehouse_id ?? null, input.warehouse_id ?? null,
        input.category_id ?? null, input.category_id ?? null,
        input.item_id ?? null, input.item_id ?? null,
        input.movement_type ?? null, input.movement_type ?? null,
        input.limit,
      ) as Array<{
      entry_date: string;
      created_at: string;
      branch_id: string;
      warehouse_id: string;
      warehouse_name: string;
      item_id: string;
      item_sku: string;
      item_name: string;
      movement_type: string;
      quantity_delta_base_units: number;
      unit_cost_milli_piasters: number;
      cost_piasters_total: number;
      reference_type: string;
      reference_id: string;
    }>;

    // Seed opening quantities before from_date for running balance per (warehouse_id:item_id)
    const openingQtyRows = ctx.db
      .prepare(
        `SELECT sm.warehouse_id, sm.item_id, COALESCE(SUM(sm.quantity_delta_base_units), 0) AS qty
         FROM stock_movements sm
         JOIN warehouses w ON w.id = sm.warehouse_id
         WHERE substr(sm.created_at, 1, 10) < ?
           AND (? = 'all' OR w.branch_id = ?)
         GROUP BY sm.warehouse_id, sm.item_id`,
      )
      .all(input.from_date, branchFilter, branchFilter) as Array<{
      warehouse_id: string;
      item_id: string;
      qty: number;
    }>;
    const runningQtyMap = new Map<string, number>(
      openingQtyRows.map((r) => [`${r.warehouse_id}:${r.item_id}`, Number(r.qty)]),
    );

    const rows = movementRows.map((m) => {
      const k = `${m.warehouse_id}:${m.item_id}`;
      const nextQty = (runningQtyMap.get(k) ?? 0) + Number(m.quantity_delta_base_units);
      runningQtyMap.set(k, nextQty);
      const signedCost =
        Number(m.quantity_delta_base_units) > 0
          ? Number(m.cost_piasters_total)
          : -Number(m.cost_piasters_total);
      return {
        entry_date: m.entry_date,
        warehouse_name: m.warehouse_name,
        item_sku: m.item_sku,
        item_name: m.item_name,
        movement_type: m.movement_type,
        quantity_delta_base_units: Number(m.quantity_delta_base_units),
        running_qty_base_units: nextQty,
        signed_cost_piasters: signedCost,
        reference: `${m.reference_type}:${m.reference_id}`,
      };
    });

    const columns: ReportColumnDescriptor[] = [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'warehouse_name', label_ar: 'المخزن', label_en: 'Warehouse', format: 'text' },
      { key: 'item_sku', label_ar: 'الكود', label_en: 'SKU', format: 'text' },
      { key: 'item_name', label_ar: 'الصنف', label_en: 'Item', format: 'text' },
      { key: 'movement_type', label_ar: 'نوع الحركة', label_en: 'Movement', format: 'text' },
      { key: 'quantity_delta_base_units', label_ar: 'الكمية', label_en: 'Qty Delta', format: 'integer' },
      { key: 'running_qty_base_units', label_ar: 'الرصيد بعد الحركة', label_en: 'Running Qty', format: 'integer' },
      { key: 'signed_cost_piasters', label_ar: 'الأثر المالي', label_en: 'Value Impact', format: 'currency_piasters' },
      { key: 'reference', label_ar: 'المرجع', label_en: 'Reference', format: 'text' },
    ];

    const kpis: ReportKpiCard[] = [
      { key: 'stock_val', label_ar: 'قيمة حركات المخزون', label_en: 'Stock Ledger Value', value: stockLedgerValuation, format: 'currency_piasters' },
      { key: 'proj_val', label_ar: 'تقييم متوسط التكلفة', label_en: 'Avg-Cost Projection', value: projectedAvgValuation, format: 'currency_piasters' },
      { key: 'gl_val', label_ar: 'رصيد حساب المخزون 1210', label_en: 'GL Account 1210', value: glInventoryAsset, format: 'currency_piasters' },
      {
        key: 'variance',
        label_ar: 'فرق المخزون عن الدفتر',
        label_en: 'Stock-vs-GL Variance',
        value: variance,
        format: 'currency_piasters',
        tone: variance === 0 ? 'success' : 'danger',
      },
    ];

    return {
      report_id: 'stock_ledger',
      title_ar: 'حركة المخزون ومطابقة الدفتر',
      title_en: 'Stock Ledger & GL Parity',
      generated_at: new Date().toISOString(),
      applied_filters: {
        from_date: input.from_date,
        to_date: input.to_date,
        branch_id: branchFilter,
        warehouse_id: input.warehouse_id ?? null,
        category_id: input.category_id ?? null,
        item_id: input.item_id ?? null,
        movement_type: input.movement_type ?? null,
      },
      kpis,
      columns,
      rows,
      parity: {
        ok: variance === 0,
        variance_piasters: variance,
        left_label: 'Stock Ledger Valuation',
        left_piasters: stockLedgerValuation,
        right_label: 'GL Inventory Asset (1210)',
        right_piasters: glInventoryAsset,
      },
      stock_ledger_valuation_piasters: stockLedgerValuation,
      projected_avg_valuation_piasters: projectedAvgValuation,
      gl_inventory_asset_piasters: glInventoryAsset,
      variance_piasters: variance,
    };
  },
});

// ============================================================
// 7. reports.builtin.posRegister
// ============================================================
export interface PosRegisterInput {
  from_date: string;
  to_date: string;
  branch_id?: string;
  shift_id?: string;
  user_id?: string;
  payment_method?: string;
  order_type?: string;
  status?: string;
  limit: number;
}

export interface PosRegisterOutput extends ReportExecutionResult {
  gross_sales_piasters: number;
  refunds_piasters: number;
  net_collected_piasters: number;
  discount_total_piasters: number;
  vat_total_piasters: number;
  gl_vat_collected_piasters: number;
  order_vat_piasters: number;
  service_charge_piasters: number;
  payment_totals: Record<string, number>;
}

export const reportsPosRegisterAction = defineAction<PosRegisterInput, PosRegisterOutput>({
  name: 'reports.builtin.posRegister',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description: 'ERPNext Layer A POS Register & Payment Summary report.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'pos_register',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'reports.builtin.posRegister');
    const fromDate = optionalDate(obj, 'from_date') ?? monthStartIso();
    const toDate = optionalDate(obj, 'to_date') ?? todayIso();
    if (fromDate > toDate) throw new Error('from_date must be <= to_date');
    const rawLimit = optionalInt(obj, 'limit') ?? 300;
    return {
      from_date: fromDate,
      to_date: toDate,
      branch_id: optionalString(obj, 'branch_id'),
      shift_id: optionalString(obj, 'shift_id'),
      user_id: optionalString(obj, 'user_id'),
      payment_method: optionalString(obj, 'payment_method'),
      order_type: optionalString(obj, 'order_type'),
      status: optionalString(obj, 'status'),
      limit: Math.max(1, Math.min(2000, rawLimit)),
    };
  },
  getEntityId(input) {
    return `${input.branch_id ?? 'all'}:${input.shift_id ?? 'all'}`;
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, input.branch_id, ['nexcore.plugin.nexcash']);
    const branchFilter = scope.effectiveBranchId;

    const paymentRows = ctx.db
      .prepare(
        `SELECT substr(op.created_at, 1, 10) AS entry_date,
                o.branch_id,
                o.shift_id,
                o.order_number,
                o.order_type,
                o.status AS order_status,
                u.name AS cashier_name,
                op.payment_method,
                op.payment_kind,
                op.amount_piasters,
                o.discount_piasters,
                o.service_charge_piasters,
                o.tax_piasters,
                COALESCE((
                  SELECT SUM(jl.debit_piasters - jl.credit_piasters)
                  FROM journal_entries je
                  JOIN journal_lines jl ON jl.journal_entry_id = je.id
                  JOIN accounts a ON a.id = jl.account_id
                  WHERE je.reference_type = 'pos_refund'
                    AND je.reference_id = o.id
                    AND a.system_role = 'vat_output_payable'
                ), 0) AS refunded_vat_piasters
         FROM order_payments op
         JOIN orders o ON o.id = op.order_id
         JOIN users u ON u.id = o.created_by
         WHERE substr(op.created_at, 1, 10) >= ?
           AND substr(op.created_at, 1, 10) <= ?
           AND (? = 'all' OR o.branch_id = ?)
           AND (? IS NULL OR op.shift_id = ?)
           AND (? IS NULL OR o.created_by = ?)
           AND (? IS NULL OR op.payment_method = ?)
           AND (? IS NULL OR o.order_type = ?)
           AND (? IS NULL OR o.status = ?)
         ORDER BY op.created_at DESC, op.rowid DESC
         LIMIT ?`,
      )
      .all(
        input.from_date,
        input.to_date,
        branchFilter, branchFilter,
        input.shift_id ?? null, input.shift_id ?? null,
        input.user_id ?? null, input.user_id ?? null,
        input.payment_method ?? null, input.payment_method ?? null,
        input.order_type ?? null, input.order_type ?? null,
        input.status ?? null, input.status ?? null,
        input.limit,
      ) as Array<{
      entry_date: string;
      branch_id: string;
      shift_id: string;
      order_number: string;
      order_type: string;
      order_status: string;
      cashier_name: string;
      payment_method: string;
      payment_kind: 'sale' | 'tip' | 'refund';
      amount_piasters: number;
      discount_piasters: number;
      service_charge_piasters: number;
      tax_piasters: number;
      refunded_vat_piasters: number;
    }>;

    let grossSales = 0;
    let refunds = 0;
    const paymentTotals: Record<string, number> = {};
    const seenOrders = new Set<string>();
    let vatTotal = 0;
    let serviceTotal = 0;

    const rows = paymentRows.map((p) => {
      const amt = Number(p.amount_piasters);
      if (p.payment_kind === 'sale') {
        grossSales += amt;
        paymentTotals[p.payment_method] = (paymentTotals[p.payment_method] ?? 0) + amt;
      } else if (p.payment_kind === 'refund') {
        refunds += amt;
        paymentTotals[p.payment_method] = (paymentTotals[p.payment_method] ?? 0) - amt;
      }
      if (!seenOrders.has(p.order_number)) {
        seenOrders.add(p.order_number);
        if (p.order_status !== 'refunded') {
          vatTotal += Math.max(0, Number(p.tax_piasters) - Number(p.refunded_vat_piasters ?? 0));
        }
        serviceTotal += Number(p.service_charge_piasters);
      }

      return {
        entry_date: p.entry_date,
        order_number: p.order_number,
        order_type: p.order_type,
        order_status: p.order_status,
        cashier_name: p.cashier_name,
        payment_method: p.payment_method,
        payment_kind: p.payment_kind,
        signed_amount_piasters: p.payment_kind === 'refund' ? -amt : amt,
      };
    });

    const orderAggregateRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(o.discount_piasters), 0) AS discount_total,
                COALESCE(SUM(o.service_charge_piasters), 0) AS service_total,
                COALESCE(SUM(
                  CASE
                    WHEN o.status != 'refunded' THEN
                      MAX(
                        0,
                        o.tax_piasters - COALESCE((
                          SELECT SUM(jl.debit_piasters - jl.credit_piasters)
                          FROM journal_entries je
                          JOIN journal_lines jl ON jl.journal_entry_id = je.id
                          JOIN accounts a ON a.id = jl.account_id
                          WHERE je.reference_type = 'pos_refund'
                            AND je.reference_id = o.id
                            AND a.system_role = 'vat_output_payable'
                        ), 0)
                      )
                    ELSE 0
                  END
                ), 0) AS order_vat_total
         FROM orders o
         WHERE substr(o.created_at, 1, 10) >= ?
           AND substr(o.created_at, 1, 10) <= ?
           AND (? = 'all' OR o.branch_id = ?)
           AND (? IS NULL OR o.shift_id = ?)
           AND (? IS NULL OR o.created_by = ?)
           AND (? IS NULL OR o.order_type = ?)
           AND (? IS NULL OR o.status = ?)
           AND o.status NOT IN ('open', 'on_hold', 'split_parent', 'merged', 'voided_before_prep', 'voided_after_prep')`,
      )
      .get(
        input.from_date,
        input.to_date,
        branchFilter,
        branchFilter,
        input.shift_id ?? null,
        input.shift_id ?? null,
        input.user_id ?? null,
        input.user_id ?? null,
        input.order_type ?? null,
        input.order_type ?? null,
        input.status ?? null,
        input.status ?? null,
      ) as
      | { discount_total: number; service_total: number; order_vat_total: number }
      | undefined;

    const glVatRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.credit_piasters - jl.debit_piasters), 0) AS gl_vat_net
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE a.system_role = 'vat_output_payable'
           AND je.entry_date >= ?
           AND je.entry_date <= ?
           AND (? = 'all' OR je.branch_id = ?)
           AND je.reference_type != 'period_close'`,
      )
      .get(input.from_date, input.to_date, branchFilter, branchFilter) as
      | { gl_vat_net: number }
      | undefined;

    const netCollected = grossSales - refunds;
    const discountTotal = Number(orderAggregateRow?.discount_total ?? 0);
    const serviceChargeTotal =
      !input.payment_method && !input.shift_id && !input.user_id && !input.order_type && !input.status
        ? Number(orderAggregateRow?.service_total ?? serviceTotal)
        : serviceTotal;
    const orderVatTotal = Number(orderAggregateRow?.order_vat_total ?? vatTotal);
    const glVatCollected = Number(glVatRow?.gl_vat_net ?? 0);
    const effectiveVatTotal =
      !input.payment_method && !input.shift_id && !input.user_id && !input.order_type && !input.status
        ? glVatCollected
        : vatTotal;

    const columns: ReportColumnDescriptor[] = [
      { key: 'entry_date', label_ar: 'التاريخ', label_en: 'Date', format: 'date' },
      { key: 'order_number', label_ar: 'رقم الفاتورة', label_en: 'Order #', format: 'text' },
      { key: 'order_type', label_ar: 'القناة', label_en: 'Channel', format: 'text' },
      { key: 'order_status', label_ar: 'الحالة', label_en: 'Status', format: 'text' },
      { key: 'cashier_name', label_ar: 'الكاشير', label_en: 'Cashier', format: 'text' },
      { key: 'payment_method', label_ar: 'وسيلة الدفع', label_en: 'Payment', format: 'text' },
      { key: 'payment_kind', label_ar: 'النوع', label_en: 'Kind', format: 'text' },
      { key: 'signed_amount_piasters', label_ar: 'المبلغ', label_en: 'Amount', format: 'currency_piasters' },
    ];

    const kpis: ReportKpiCard[] = [
      { key: 'gross', label_ar: 'إجمالي التحصيل', label_en: 'Gross Collected', value: grossSales, format: 'currency_piasters' },
      { key: 'refunds', label_ar: 'المرتجعات', label_en: 'Refunds', value: refunds, format: 'currency_piasters', tone: refunds > 0 ? 'warning' : 'neutral' },
      { key: 'net', label_ar: 'صافي التحصيل', label_en: 'Net Collected', value: netCollected, format: 'currency_piasters', tone: 'success' },
      { key: 'vat', label_ar: 'ضريبة المخرجات (2020)', label_en: 'GL Output VAT (2020)', value: effectiveVatTotal, format: 'currency_piasters' },
      { key: 'discount', label_ar: 'الخصومات', label_en: 'Discounts', value: discountTotal, format: 'currency_piasters', tone: discountTotal > 0 ? 'warning' : 'neutral' },
    ];

    return {
      report_id: 'pos_register',
      title_ar: 'سجل الكاشير وطرق الدفع',
      title_en: 'POS Register & Payments',
      generated_at: new Date().toISOString(),
      applied_filters: {
        from_date: input.from_date,
        to_date: input.to_date,
        branch_id: branchFilter,
        shift_id: input.shift_id ?? null,
        user_id: input.user_id ?? null,
        payment_method: input.payment_method ?? null,
        order_type: input.order_type ?? null,
        status: input.status ?? null,
      },
      kpis,
      columns,
      rows,
      gross_sales_piasters: grossSales,
      refunds_piasters: refunds,
      net_collected_piasters: netCollected,
      discount_total_piasters: discountTotal,
      vat_total_piasters: effectiveVatTotal,
      gl_vat_collected_piasters: glVatCollected,
      order_vat_piasters: orderVatTotal,
      service_charge_piasters: serviceChargeTotal,
      payment_totals: paymentTotals,
    };
  },
});

// ============================================================
// 8. reports.custom.run
// ============================================================
export interface ReportsCustomRunInput {
  report_id?: string;
  blueprint?: Record<string, unknown>;
  filters: Record<string, unknown>;
  reports_dir?: string;
}

export const reportsCustomRunAction = defineAction<
  ReportsCustomRunInput,
  ReportExecutionResult
>({
  name: 'reports.custom.run',
  module: 'reports',
  permissionCode: 'accounting.reports.read',
  description: 'Executes a saved custom report or safe preview blueprint with dynamic filters.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'custom_report',
  validate(raw) {
    const obj = asRecord(raw, 'reports.custom.run');
    const reportId = optionalString(obj, 'report_id');
    const bpRaw =
      obj['blueprint'] && typeof obj['blueprint'] === 'object' && !Array.isArray(obj['blueprint'])
        ? (obj['blueprint'] as Record<string, unknown>)
        : undefined;
    if (!reportId && !bpRaw) {
      throw new Error('reports.custom.run requires report_id or blueprint');
    }
    const filters =
      obj['filters'] && typeof obj['filters'] === 'object' && !Array.isArray(obj['filters'])
        ? (obj['filters'] as Record<string, unknown>)
        : {};
    return {
      report_id: reportId,
      blueprint: bpRaw,
      filters,
      reports_dir: optionalString(obj, 'reports_dir'),
    };
  },
  getEntityId(input) {
    return input.report_id ?? 'preview';
  },
  handler(ctx, input) {
    const scope = resolveReportCallerScope(ctx, optionalString(input.filters, 'branch_id'), []);
    const safeReportsDir = input.reports_dir ? resolveSafeReportsDir(input.reports_dir) : undefined;
    const store = new CustomReportStore({ reportsDir: safeReportsDir });
    const bpId =
      input.blueprint && typeof input.blueprint['id'] === 'string' ? input.blueprint['id'] : '';
    const blueprint = input.blueprint
      ? bpId && store.getById(bpId) && !input.blueprint['dataset']
        ? store.getById(bpId)!
        : ((): ReturnType<typeof toCustomReportCatalogEntry>['blueprint'] => {
            // validate blueprint strictly
            return executeValidationBlueprint(input.blueprint);
          })()
      : store.getById(input.report_id!);

    if (!blueprint) {
      throw new Error(`REPORT_NOT_FOUND: custom report '${input.report_id ?? ''}'`);
    }

    return executeCustomReportBlueprint({
      db: ctx.db,
      harness: reportsHarness,
      blueprint,
      filters: input.filters,
      actorRole: scope.roleCode,
      actorBranchId: scope.actorBranchId,
    });
  },
});

function executeValidationBlueprint(raw: Record<string, unknown>) {
  // Reuse validateCustomReportBlueprint via CustomReportStore helper
  const temp = new CustomReportStore({ inMemoryOnly: true });
  return temp.save(raw, 'preview');
}

// ============================================================
// 9. reports.export.generate
// ============================================================
export interface ReportsExportGenerateInput {
  report_id: string;
  format: 'csv' | 'xlsx';
  filters: Record<string, unknown>;
  reports_dir?: string;
  output_path?: string;
}

export interface ReportsExportGenerateOutput {
  report_id: string;
  format: 'csv' | 'xlsx';
  file_path: string;
  byte_length: number;
  row_count: number;
}

function runReportById(
  ctx: ActionTransactionContext,
  reportId: string,
  filters: Record<string, unknown>,
  reportsDir?: string,
): ReportExecutionResult {
  switch (reportId) {
    case 'balance_sheet':
      return reportsBalanceSheetAction.definition.handler(
        ctx,
        reportsBalanceSheetAction.definition.validate(filters),
      );
    case 'gl_detail':
      return reportsGlDetailAction.definition.handler(
        ctx,
        reportsGlDetailAction.definition.validate(filters),
      );
    case 'ar_ap_aging':
      return reportsAgingAction.definition.handler(
        ctx,
        reportsAgingAction.definition.validate(filters),
      );
    case 'gross_profit':
      return reportsGrossProfitAction.definition.handler(
        ctx,
        reportsGrossProfitAction.definition.validate(filters),
      );
    case 'stock_ledger':
      return reportsStockLedgerAction.definition.handler(
        ctx,
        reportsStockLedgerAction.definition.validate(filters),
      );
    case 'pos_register':
      return reportsPosRegisterAction.definition.handler(
        ctx,
        reportsPosRegisterAction.definition.validate(filters),
      );
    default:
      return reportsCustomRunAction.definition.handler(ctx, {
        report_id: reportId,
        filters,
        reports_dir: reportsDir,
      });
  }
}

export const reportsExportGenerateAction = defineAction<
  ReportsExportGenerateInput,
  ReportsExportGenerateOutput
>({
  name: 'reports.export.generate',
  module: 'reports',
  permissionCode: 'accounting.reports.export',
  additionalPermissionCodes: ['accounting.reports.read'],
  description: 'Generates offline UTF-8 BOM CSV or binary XLSX workbook for any built-in or custom report.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'reports_export',
  validate(raw) {
    const obj = asRecord(raw, 'reports.export.generate');
    const reportId = optionalString(obj, 'report_id');
    if (!reportId) throw new Error('reports.export.generate.report_id is required');
    const formatRaw = optionalString(obj, 'format') ?? 'xlsx';
    if (formatRaw !== 'csv' && formatRaw !== 'xlsx') {
      throw new Error("format must be 'csv' or 'xlsx'");
    }
    const filters =
      obj['filters'] && typeof obj['filters'] === 'object' && !Array.isArray(obj['filters'])
        ? (obj['filters'] as Record<string, unknown>)
        : {};
    return {
      report_id: reportId,
      format: formatRaw,
      filters,
      reports_dir: optionalString(obj, 'reports_dir'),
      output_path: optionalString(obj, 'output_path'),
    };
  },
  getEntityId(input) {
    return input.report_id;
  },
  handler(ctx, input) {
    const safeReportsDir = input.reports_dir ? resolveSafeReportsDir(input.reports_dir) : undefined;
    const result = runReportById(ctx, input.report_id, input.filters, safeReportsDir);

    const headers = result.columns.map((c) => `${c.label_ar} (${c.label_en})`);
    const tableRows: DailyExportCellValue[][] = result.rows.map((row) =>
      result.columns.map((col) => {
        const val = row[col.key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          if (col.format === 'currency_piasters') {
            return Number((val / 100).toFixed(2));
          }
          if (col.format === 'bps_percent') {
            return Number((val / 100).toFixed(2));
          }
          return val;
        }
        return typeof val === 'string'
          ? val
          : typeof val === 'boolean'
            ? String(val)
            : '';
      }),
    );

    const allowedRoots = [resolveDefaultReportsDir(), os.tmpdir()];
    const defaultOutPath = path.join(
      os.tmpdir(),
      `nexcore-report-${input.report_id}-${crypto.randomUUID().slice(0, 8)}.${input.format}`,
    );
    const outPath = assertPathWithinAllowedRoots(
      input.output_path ?? defaultOutPath,
      allowedRoots,
      { label: 'reports.export.generate.output_path', allowedExtensions: [`.${input.format}`] },
    );

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const buf =
      input.format === 'csv'
        ? buildUtf8CsvBuffer(headers, tableRows)
        : buildXlsxBuffer(result.title_en.slice(0, 31) || 'NexReport', headers, tableRows);
    fs.writeFileSync(outPath, buf);

    return {
      report_id: input.report_id,
      format: input.format,
      file_path: outPath,
      byte_length: buf.length,
      row_count: result.rows.length,
    };
  },
});
