import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  REQUIRED_ACCOUNT_SYSTEM_ROLES,
  isV26SchemaApplied,
  verifyBootGuard,
} from '@nexcore/database';

export type OrderChannelType = 'dine_in' | 'takeaway' | 'delivery' | 'aggregator';
export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type SubledgerEntityType =
  | 'supplier'
  | 'customer'
  | 'courier'
  | 'employee'
  | 'bank'
  | 'tax_authority';

export interface AccountRow {
  id: string;
  code: string;
  name: string;
  account_type: AccountType;
  system_role: string | null;
  is_active: number;
  parent_account_id?: string | null;
  is_group?: number;
}

export interface TaxPolicyRecord {
  id: string;
  branch_id: string;
  policy_version: number;
  tax_rate_bps: number;
  service_charge_bps: number;
  service_charge_scope: 'dine_in' | 'none';
  service_base_config: 'net_after_discount' | 'gross';
  price_includes_tax: 0 | 1;
  cash_rounding_step_piasters: 1 | 5 | 10 | 25 | 50 | 100;
  effective_from: string;
}

export interface TaxLineItemInput {
  unit_price_piasters: number;
  quantity?: number;
  quantity_thousandths?: number;
  line_net_piasters?: number;
}

export interface FiveStepTaxInput {
  order_type: OrderChannelType;
  policy: Pick<
    TaxPolicyRecord,
    | 'tax_rate_bps'
    | 'service_charge_bps'
    | 'service_charge_scope'
    | 'service_base_config'
    | 'price_includes_tax'
    | 'cash_rounding_step_piasters'
  >;
  line_items?: TaxLineItemInput[];
  subtotal_piasters?: number;
  is_net_subtotal?: boolean;
  discount_piasters?: number;
  delivery_fee_piasters?: number;
}

export interface FiveStepTaxBreakdown {
  order_type: OrderChannelType;
  step1_net_before_discount_piasters: number;
  step2_discount_piasters: number;
  step2_net_after_discount_piasters: number;
  step3_service_charge_piasters: number;
  step4_vat_base_piasters: number;
  step4_vat_piasters: number;
  delivery_fee_piasters: number;
  step5_total_piasters: number;
}

export interface CashRoundingResult {
  totalBeforeRoundingPiasters: number;
  stepPiasters: number;
  roundedTotalPiasters: number;
  roundingDeltaPiasters: number;
}

export interface JournalLineInput {
  account_id?: string;
  account_code?: string;
  system_role?: string;
  cost_center_id?: string | null;
  subledger_entity_type?: SubledgerEntityType | null;
  subledger_entity_id?: string | null;
  debit_piasters: number;
  credit_piasters: number;
  memo?: string | null;
}

export interface PostedJournalResult {
  journal_entry_id: string;
  entry_number: string;
  branch_id: string;
  period_id: string;
  entry_date: string;
  total_debit_piasters: number;
  total_credit_piasters: number;
  line_count: number;
}

/**
 * Verifies the 35 seeded system roles exist, are unique, and are active via boot guard.
 */
export function verifyAccountingChartIntegrity(db: DatabaseSync): {
  totalAccounts: number;
  activeRequiredRoles: number;
} {
  verifyBootGuard(db);

  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM accounts')
    .get() as { cnt: number } | undefined;
  const totalAccounts = Number(countRow?.cnt ?? 0);
  const expectedRoles = REQUIRED_ACCOUNT_SYSTEM_ROLES.length;

  if (totalAccounts < expectedRoles) {
    throw new Error(
      `ACCOUNTING_CHART_INTEGRITY_ERROR: expected at least ${expectedRoles} accounts, found ${totalAccounts}`,
    );
  }

  const activeRows = db
    .prepare(
      `SELECT system_role
       FROM accounts
       WHERE is_active = 1 AND system_role IS NOT NULL`,
    )
    .all() as Array<{ system_role: string }>;
  const activeRoleSet = new Set(activeRows.map((row) => row.system_role));

  for (const requiredRole of REQUIRED_ACCOUNT_SYSTEM_ROLES) {
    if (!activeRoleSet.has(requiredRole)) {
      throw new Error(
        `ACCOUNTING_CHART_INTEGRITY_ERROR: required system_role '${requiredRole}' missing or inactive`,
      );
    }
  }

  return {
    totalAccounts,
    activeRequiredRoles: expectedRoles,
  };
}

/**
 * Resolves the active default non-group cost center for a branch when v2.6 schema is applied.
 */
export function resolveDefaultCostCenterId(db: DatabaseSync, branchId: string): string | null {
  if (!isV26SchemaApplied(db)) {
    return null;
  }
  const byDefault = db
    .prepare(
      `SELECT id
       FROM cost_centers
       WHERE branch_id = ?
         AND is_default = 1
         AND is_active = 1
         AND is_group = 0
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .get(branchId) as { id: string } | undefined;
  if (byDefault) {
    return byDefault.id;
  }
  const fallbackId = `cc_${branchId}`;
  const byFallback = db
    .prepare(
      `SELECT id
       FROM cost_centers
       WHERE id = ?
         AND is_active = 1
         AND is_group = 0`,
    )
    .get(fallbackId) as { id: string } | undefined;
  return byFallback?.id ?? null;
}

/**
 * Ensures a fiscal_years row covers the given ISO date on v2.6 databases,
 * auto-creating the standard calendar year (YYYY-01-01..YYYY-12-31) when no overlap exists.
 */
export function ensureFiscalYearForDate(db: DatabaseSync, isoDate: string): string | null {
  if (!isV26SchemaApplied(db)) {
    return null;
  }
  const { year, datePart } = parseIsoYearMonth(isoDate);
  const covering = db
    .prepare(
      `SELECT id
       FROM fiscal_years
       WHERE year_start_date <= ? AND year_end_date >= ?
       ORDER BY is_default DESC, year_start_date ASC
       LIMIT 1`,
    )
    .get(datePart, datePart) as { id: string } | undefined;
  if (covering) {
    return covering.id;
  }

  const calStart = `${String(year)}-01-01`;
  const calEnd = `${String(year)}-12-31`;
  const overlapping = db
    .prepare(
      `SELECT id
       FROM fiscal_years
       WHERE year_start_date <= ? AND year_end_date >= ?
       LIMIT 1`,
    )
    .get(calEnd, calStart) as { id: string } | undefined;
  if (overlapping) {
    return null;
  }

  const fyId = `fy_${String(year)}`;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO fiscal_years (
      id, name, year_start_date, year_end_date, is_short_year, status, is_default, created_at
    ) VALUES (?, ?, ?, ?, 0, 'open', 0, ?)`,
  ).run(fyId, String(year), calStart, calEnd, nowIso);
  return fyId;
}

/**
 * Resolves an active account row by its unique system_role.
 */
export function getAccountBySystemRole(db: DatabaseSync, systemRole: string): AccountRow {
  const v26 = isV26SchemaApplied(db);
  const row = db
    .prepare(
      v26
        ? `SELECT id, code, name, account_type, system_role, is_active, parent_account_id, is_group
           FROM accounts
           WHERE system_role = ?`
        : `SELECT id, code, name, account_type, system_role, is_active
           FROM accounts
           WHERE system_role = ?`,
    )
    .get(systemRole) as AccountRow | undefined;

  if (!row || row.is_active !== 1) {
    throw new Error(`ACCOUNT_NOT_FOUND_OR_INACTIVE: system_role='${systemRole}'`);
  }
  return row;
}

/**
 * Resolves an active account row by ID or falls back cleanly with an explicit error.
 */
export function getAccountById(db: DatabaseSync, accountId: string): AccountRow {
  const v26 = isV26SchemaApplied(db);
  const row = db
    .prepare(
      v26
        ? `SELECT id, code, name, account_type, system_role, is_active, parent_account_id, is_group
           FROM accounts
           WHERE id = ?`
        : `SELECT id, code, name, account_type, system_role, is_active
           FROM accounts
           WHERE id = ?`,
    )
    .get(accountId) as AccountRow | undefined;

  if (!row || row.is_active !== 1) {
    throw new Error(`ACCOUNT_NOT_FOUND_OR_INACTIVE: id='${accountId}'`);
  }
  return row;
}

/**
 * Resolves an active account row by code or falls back cleanly with an explicit error.
 */
export function getAccountByCode(db: DatabaseSync, code: string): AccountRow {
  const v26 = isV26SchemaApplied(db);
  const row = db
    .prepare(
      v26
        ? `SELECT id, code, name, account_type, system_role, is_active, parent_account_id, is_group
           FROM accounts
           WHERE code = ?`
        : `SELECT id, code, name, account_type, system_role, is_active
           FROM accounts
           WHERE code = ?`,
    )
    .get(code) as AccountRow | undefined;

  if (!row || row.is_active !== 1) {
    throw new Error(`ACCOUNT_NOT_FOUND_OR_INACTIVE: code='${code}'`);
  }
  return row;
}

const TENDER_SYSTEM_ROLES: ReadonlySet<string> = new Set([
  'cash_drawer',
  'main_safe',
  'bank_card_pos',
  'mobile_wallet',
  'instapay',
  'driver_custody',
]);

function isUnderCashOrCustodySubtree(db: DatabaseSync, row: AccountRow): boolean {
  if (row.account_type !== 'asset' || row.is_active !== 1 || Number(row.is_group ?? 0) === 1) {
    return false;
  }
  if (row.system_role !== null) {
    return TENDER_SYSTEM_ROLES.has(row.system_role);
  }
  const visited = new Set<string>();
  let parentId = row.parent_account_id ?? null;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    if (parentId === 'acc_grp_1001' || parentId === 'acc_grp_1100') {
      return true;
    }
    const parent = db
      .prepare('SELECT parent_account_id FROM accounts WHERE id = ?')
      .get(parentId) as { parent_account_id: string | null } | undefined;
    parentId = parent?.parent_account_id ?? null;
  }
  return false;
}

/**
 * Resolves any active non-group cash, bank, or custody asset account eligible for payment/receipt/transfer.
 */
export function resolveSelectableCashOrCustodyAccount(
  db: DatabaseSync,
  accountId: string,
): AccountRow {
  const row = getAccountById(db, accountId);
  if (Number(row.is_group ?? 0) === 1) {
    throw new Error(`GROUP_ACCOUNT_POSTING_FORBIDDEN: '${row.code}'`);
  }
  if (!isUnderCashOrCustodySubtree(db, row)) {
    throw new Error(
      `INVALID_PAYMENT_ACCOUNT: account '${row.code}' (${row.name}) is not a cash, bank, or custody account`,
    );
  }
  return row;
}

/**
 * Lists all active non-group cash, bank, and custody accounts in the chart of accounts.
 */
export function listSelectableCashOrCustodyAccounts(db: DatabaseSync): AccountRow[] {
  const v26 = isV26SchemaApplied(db);
  const rows = db
    .prepare(
      v26
        ? `SELECT id, code, name, account_type, system_role, is_active, parent_account_id, is_group
           FROM accounts
           WHERE account_type = 'asset' AND is_active = 1 AND COALESCE(is_group, 0) = 0
           ORDER BY code ASC`
        : `SELECT id, code, name, account_type, system_role, is_active
           FROM accounts
           WHERE account_type = 'asset' AND is_active = 1
           ORDER BY code ASC`,
    )
    .all() as unknown as AccountRow[];
  return rows.filter((r) => isUnderCashOrCustodySubtree(db, r));
}

/**
 * Loads the active tax policy for a branch (specific version if given, otherwise latest).
 */
export function resolveBranchTaxPolicy(
  db: DatabaseSync,
  branchId: string,
  policyId?: string,
): TaxPolicyRecord {
  const row = (
    policyId
      ? db
          .prepare(
            `SELECT id, branch_id, policy_version, tax_rate_bps, service_charge_bps,
                    service_charge_scope, service_base_config, price_includes_tax,
                    cash_rounding_step_piasters, effective_from
             FROM branch_tax_policies
             WHERE id = ? AND branch_id = ?`,
          )
          .get(policyId, branchId)
      : db
          .prepare(
            `SELECT id, branch_id, policy_version, tax_rate_bps, service_charge_bps,
                    service_charge_scope, service_base_config, price_includes_tax,
                    cash_rounding_step_piasters, effective_from
             FROM branch_tax_policies
             WHERE branch_id = ?
             ORDER BY policy_version DESC
             LIMIT 1`,
          )
          .get(branchId)
  ) as TaxPolicyRecord | undefined;

  if (!row) {
    throw new Error(`TAX_POLICY_NOT_FOUND: branch='${branchId}', policy='${policyId ?? 'latest'}'`);
  }
  return row;
}

/**
 * Extracts year and month from an ISO date string (YYYY-MM-DD or full ISO timestamp).
 */
export function parseIsoYearMonth(entryDate: string): { year: number; month: number; datePart: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(entryDate.trim());
  if (!match) {
    throw new Error(`INVALID_ENTRY_DATE: expected YYYY-MM-DD, got '${entryDate}'`);
  }
  const year = Number.parseInt(match[1] ?? '0', 10);
  const month = Number.parseInt(match[2] ?? '0', 10);
  const day = Number.parseInt(match[3] ?? '0', 10);
  if (year < 2020 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`INVALID_ENTRY_DATE: out-of-range calendar date '${entryDate}'`);
  }
  return {
    year,
    month,
    datePart: `${match[1]}-${match[2]}-${match[3]}`,
  };
}

/**
 * Resolves the period_id for an entry date, creating an open monthly period row if none exists.
 * If an existing period row is already closed, returns its id so SQLite trg_journal_entries_closed_period
 * enforces the closed-period lock cleanly at write time.
 */
export function resolvePeriodIdForEntry(
  db: DatabaseSync,
  branchId: string,
  entryDate: string,
  explicitPeriodId?: string,
): string {
  if (explicitPeriodId) {
    const existingById = db
      .prepare('SELECT id, branch_id FROM accounting_periods WHERE id = ?')
      .get(explicitPeriodId) as { id: string; branch_id: string } | undefined;
    if (!existingById) {
      throw new Error(`ACCOUNTING_PERIOD_NOT_FOUND: '${explicitPeriodId}'`);
    }
    if (existingById.branch_id !== branchId) {
      throw new Error(
        `ACCOUNTING_PERIOD_BRANCH_MISMATCH: period '${explicitPeriodId}' belongs to '${existingById.branch_id}'`,
      );
    }
    return existingById.id;
  }

  const { year, month, datePart } = parseIsoYearMonth(entryDate);
  const existing = db
    .prepare(
      `SELECT id
       FROM accounting_periods
       WHERE branch_id = ? AND year = ? AND month = ?`,
    )
    .get(branchId, year, month) as { id: string } | undefined;

  if (existing) {
    if (isV26SchemaApplied(db)) {
      const fyId = ensureFiscalYearForDate(db, datePart);
      if (fyId) {
        db.prepare(
          `UPDATE accounting_periods
           SET fiscal_year_id = COALESCE(fiscal_year_id, ?)
           WHERE id = ?`,
        ).run(fyId, existing.id);
      }
    }
    return existing.id;
  }

  const periodId = `period_${branchId}_${String(year)}_${String(month).padStart(2, '0')}`;
  if (isV26SchemaApplied(db)) {
    const fyId = ensureFiscalYearForDate(db, datePart);
    db.prepare(
      `INSERT INTO accounting_periods (id, branch_id, year, month, status, closed_at, closed_by, fiscal_year_id)
       VALUES (?, ?, ?, ?, 'open', NULL, NULL, ?)`,
    ).run(periodId, branchId, year, month, fyId);
  } else {
    db.prepare(
      `INSERT INTO accounting_periods (id, branch_id, year, month, status, closed_at, closed_by)
       VALUES (?, ?, ?, ?, 'open', NULL, NULL)`,
    ).run(periodId, branchId, year, month);
  }

  return periodId;
}

/**
 * Integer-only 5-step VAT & service charge engine:
 * 1) Line net (extracts net from gross when price_includes_tax = 1 unless input is already net)
 * 2) Discount deduction
 * 3) Dine-in scoped service charge
 * 4) VAT on (net_after_discount + service_charge)
 * 5) Final invoice total before cash rounding
 */
export function calculateFiveStepTaxAndService(input: FiveStepTaxInput): FiveStepTaxBreakdown {
  const { policy, order_type } = input;
  const discountPiasters = input.discount_piasters ?? 0;
  const deliveryFeePiasters = input.delivery_fee_piasters ?? 0;

  if (!Number.isInteger(discountPiasters) || discountPiasters < 0) {
    throw new Error('discount_piasters must be a non-negative integer');
  }
  if (!Number.isInteger(deliveryFeePiasters) || deliveryFeePiasters < 0) {
    throw new Error('delivery_fee_piasters must be a non-negative integer');
  }

  let step1NetBeforeDiscount = 0;

  if (input.line_items && input.line_items.length > 0) {
    for (const line of input.line_items) {
      if (!Number.isInteger(line.unit_price_piasters) || line.unit_price_piasters < 0) {
        throw new Error('line_items[].unit_price_piasters must be a non-negative integer');
      }
      if (line.line_net_piasters !== undefined) {
        if (!Number.isInteger(line.line_net_piasters) || line.line_net_piasters < 0) {
          throw new Error('line_items[].line_net_piasters must be a non-negative integer');
        }
        step1NetBeforeDiscount += line.line_net_piasters;
        continue;
      }

      const qtyThousandths =
        line.quantity_thousandths !== undefined
          ? line.quantity_thousandths
          : Math.round((line.quantity ?? 1) * 1000);
      if (!Number.isInteger(qtyThousandths) || qtyThousandths <= 0) {
        throw new Error('line_items[] quantity must be a positive number');
      }

      const extendedPrice = Math.round((line.unit_price_piasters * qtyThousandths) / 1000);
      if (policy.price_includes_tax === 1 && input.is_net_subtotal !== true) {
        step1NetBeforeDiscount += Math.round((extendedPrice * 10000) / (10000 + policy.tax_rate_bps));
      } else {
        step1NetBeforeDiscount += extendedPrice;
      }
    }
  } else if (input.subtotal_piasters !== undefined) {
    if (!Number.isInteger(input.subtotal_piasters) || input.subtotal_piasters < 0) {
      throw new Error('subtotal_piasters must be a non-negative integer');
    }
    if (policy.price_includes_tax === 1 && input.is_net_subtotal !== true) {
      step1NetBeforeDiscount = Math.round(
        (input.subtotal_piasters * 10000) / (10000 + policy.tax_rate_bps),
      );
    } else {
      step1NetBeforeDiscount = input.subtotal_piasters;
    }
  } else {
    throw new Error('Either line_items or subtotal_piasters must be supplied');
  }

  if (discountPiasters > step1NetBeforeDiscount) {
    throw new Error(
      `discount_piasters (${discountPiasters}) cannot exceed step1 net (${step1NetBeforeDiscount})`,
    );
  }

  // Step 2: Subtract discount from net subtotal
  const step2NetAfterDiscount = step1NetBeforeDiscount - discountPiasters;

  // Step 3: Service charge applies only when policy scope is 'dine_in' AND order is 'dine_in'
  const serviceApplies = policy.service_charge_scope === 'dine_in' && order_type === 'dine_in';
  const serviceBase =
    policy.service_base_config === 'gross' ? step1NetBeforeDiscount : step2NetAfterDiscount;
  const step3ServiceCharge = serviceApplies
    ? Math.round((serviceBase * policy.service_charge_bps) / 10000)
    : 0;

  // Step 4: VAT computed over taxable base (net_after_discount + service_charge)
  const step4VatBase = step2NetAfterDiscount + step3ServiceCharge;
  const step4Vat = Math.round((step4VatBase * policy.tax_rate_bps) / 10000);

  // Step 5: Invoice total before cash rounding
  const step5Total = step2NetAfterDiscount + step3ServiceCharge + step4Vat + deliveryFeePiasters;

  return {
    order_type,
    step1_net_before_discount_piasters: step1NetBeforeDiscount,
    step2_discount_piasters: discountPiasters,
    step2_net_after_discount_piasters: step2NetAfterDiscount,
    step3_service_charge_piasters: step3ServiceCharge,
    step4_vat_base_piasters: step4VatBase,
    step4_vat_piasters: step4Vat,
    delivery_fee_piasters: deliveryFeePiasters,
    step5_total_piasters: step5Total,
  };
}

/**
 * Pure integer cash rounding applied once on an invoice total (half-up).
 * Zero floating-point math used.
 */
export function applyInvoiceCashRounding(
  totalPiasters: number,
  stepPiasters: number,
): CashRoundingResult {
  if (!Number.isInteger(totalPiasters) || totalPiasters < 0) {
    throw new Error('totalPiasters must be a non-negative integer');
  }
  if (!Number.isInteger(stepPiasters) || stepPiasters <= 0) {
    throw new Error('stepPiasters must be a positive integer');
  }

  const remainder = totalPiasters % stepPiasters;
  let roundedTotalPiasters = totalPiasters;

  if (remainder !== 0) {
    if (remainder * 2 >= stepPiasters) {
      roundedTotalPiasters = totalPiasters + (stepPiasters - remainder);
    } else {
      roundedTotalPiasters = totalPiasters - remainder;
    }
  }

  return {
    totalBeforeRoundingPiasters: totalPiasters,
    stepPiasters,
    roundedTotalPiasters,
    roundingDeltaPiasters: roundedTotalPiasters - totalPiasters,
  };
}

/**
 * Maps sales channel type to its Appendix E.5 chart system_role.
 */
export function getRevenueSystemRoleForOrderType(orderType: OrderChannelType): string {
  switch (orderType) {
    case 'dine_in':
      return 'sales_revenue_dine_in';
    case 'takeaway':
      return 'sales_revenue_takeaway';
    case 'delivery':
      return 'sales_revenue_delivery';
    case 'aggregator':
      return 'sales_revenue_aggregator';
  }
}

/**
 * Builds balanced journal lines for a paid sale invoice including 5-step VAT, service charge,
 * and optional once-per-invoice cash rounding posted to rounding_gain_loss (acc_6040).
 */
export function buildSaleInvoiceJournalLines(params: {
  breakdown: FiveStepTaxBreakdown;
  paymentAccountRole: 'cash_drawer' | 'bank_card_pos' | 'mobile_wallet' | 'instapay' | 'aggregator_receivable';
  applyCashRounding: boolean;
  cashRoundingStepPiasters: number;
}): {
  lines: JournalLineInput[];
  rounding: CashRoundingResult;
} {
  const { breakdown, paymentAccountRole, applyCashRounding, cashRoundingStepPiasters } = params;
  const rounding =
    applyCashRounding && paymentAccountRole === 'cash_drawer'
      ? applyInvoiceCashRounding(breakdown.step5_total_piasters, cashRoundingStepPiasters)
      : applyInvoiceCashRounding(breakdown.step5_total_piasters, 1);

  const lines: JournalLineInput[] = [];

  if (rounding.roundedTotalPiasters > 0) {
    lines.push({
      system_role: paymentAccountRole,
      debit_piasters: rounding.roundedTotalPiasters,
      credit_piasters: 0,
      memo: `Sale tender (${paymentAccountRole})`,
    });
  }

  if (breakdown.step2_discount_piasters > 0) {
    lines.push({
      system_role: 'discounts_allowed',
      debit_piasters: breakdown.step2_discount_piasters,
      credit_piasters: 0,
      memo: 'Allowed order discount',
    });
  }

  if (breakdown.step1_net_before_discount_piasters > 0) {
    lines.push({
      system_role: getRevenueSystemRoleForOrderType(breakdown.order_type),
      debit_piasters: 0,
      credit_piasters: breakdown.step1_net_before_discount_piasters,
      memo: `Gross net sales (${breakdown.order_type})`,
    });
  }

  if (breakdown.step3_service_charge_piasters > 0) {
    lines.push({
      system_role: 'service_charge_revenue',
      debit_piasters: 0,
      credit_piasters: breakdown.step3_service_charge_piasters,
      memo: 'Dine-in service charge',
    });
  }

  if (breakdown.delivery_fee_piasters > 0) {
    lines.push({
      system_role: 'delivery_fee_revenue',
      debit_piasters: 0,
      credit_piasters: breakdown.delivery_fee_piasters,
      memo: 'Delivery fee revenue',
    });
  }

  if (breakdown.step4_vat_piasters > 0) {
    lines.push({
      system_role: 'vat_output_payable',
      debit_piasters: 0,
      credit_piasters: breakdown.step4_vat_piasters,
      memo: 'VAT output payable',
    });
  }

  if (rounding.roundingDeltaPiasters > 0) {
    lines.push({
      system_role: 'rounding_gain_loss',
      debit_piasters: 0,
      credit_piasters: rounding.roundingDeltaPiasters,
      memo: 'Invoice cash rounding gain',
    });
  } else if (rounding.roundingDeltaPiasters < 0) {
    lines.push({
      system_role: 'rounding_gain_loss',
      debit_piasters: Math.abs(rounding.roundingDeltaPiasters),
      credit_piasters: 0,
      memo: 'Invoice cash rounding loss',
    });
  }

  return { lines, rounding };
}

/**
 * Generates a unique, human-readable sequential entry_number within the database.
 */
export function generateNextEntryNumber(db: DatabaseSync, entryDate: string): string {
  const { year, month } = parseIsoYearMonth(entryDate);
  const ym = `${String(year)}${String(month).padStart(2, '0')}`;
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM journal_entries')
    .get() as { cnt: number } | undefined;
  let seq = Number(countRow?.cnt ?? 0) + 1;
  let candidate = `JE-${ym}-${String(seq).padStart(6, '0')}`;
  while (
    db.prepare('SELECT 1 FROM journal_entries WHERE entry_number = ?').get(candidate) !== undefined
  ) {
    seq += 1;
    candidate = `JE-${ym}-${String(seq).padStart(6, '0')}`;
  }
  return candidate;
}

/**
 * Validates balanced double-entry invariant and inserts journal_entries + journal_lines.
 * Enforces chart integrity, valid accounts, and SQLite closed-period triggers.
 */
export function postBalancedJournalEntry(
  db: DatabaseSync,
  params: {
    branchId: string;
    entryDate: string;
    periodId?: string;
    description: string;
    referenceType?: string | null;
    referenceId?: string | null;
    reversalOfEntryId?: string | null;
    idempotencyKey: string;
    createdBy: string | null;
    lines: JournalLineInput[];
  },
): PostedJournalResult {
  verifyAccountingChartIntegrity(db);

  const branchRow = db
    .prepare('SELECT id FROM branches WHERE id = ?')
    .get(params.branchId) as { id: string } | undefined;
  if (!branchRow) {
    throw new Error(`BRANCH_NOT_FOUND: '${params.branchId}'`);
  }

  const { datePart } = parseIsoYearMonth(params.entryDate);
  const periodId = resolvePeriodIdForEntry(db, params.branchId, datePart, params.periodId);

  if (params.reversalOfEntryId) {
    const orig = db
      .prepare('SELECT id, branch_id FROM journal_entries WHERE id = ?')
      .get(params.reversalOfEntryId) as { id: string; branch_id: string } | undefined;
    if (!orig) {
      throw new Error(`REVERSAL_TARGET_NOT_FOUND: '${params.reversalOfEntryId}'`);
    }
    if (orig.branch_id !== params.branchId) {
      throw new Error(
        `REVERSAL_BRANCH_MISMATCH: original entry '${params.reversalOfEntryId}' belongs to '${orig.branch_id}'`,
      );
    }
  }

  if (params.lines.length < 2) {
    throw new Error('JOURNAL_REQUIRES_AT_LEAST_TWO_LINES');
  }

  const v26 = isV26SchemaApplied(db);
  const defaultBranchCostCenterId = v26 ? resolveDefaultCostCenterId(db, params.branchId) : null;
  let totalDebit = 0;
  let totalCredit = 0;

  const resolvedLines = params.lines.map((line, idx) => {
    if (!Number.isInteger(line.debit_piasters) || line.debit_piasters < 0) {
      throw new Error(`line[${idx}].debit_piasters must be a non-negative integer`);
    }
    if (!Number.isInteger(line.credit_piasters) || line.credit_piasters < 0) {
      throw new Error(`line[${idx}].credit_piasters must be a non-negative integer`);
    }
    if (line.debit_piasters > 0 && line.credit_piasters > 0) {
      throw new Error(`line[${idx}] cannot have both debit > 0 and credit > 0`);
    }
    if (line.debit_piasters === 0 && line.credit_piasters === 0) {
      throw new Error(`line[${idx}] must have either debit > 0 or credit > 0`);
    }

    const account = line.account_id
      ? getAccountById(db, line.account_id)
      : line.account_code
        ? getAccountByCode(db, line.account_code)
        : line.system_role
          ? getAccountBySystemRole(db, line.system_role)
          : null;

    if (!account) {
      throw new Error(`line[${idx}] must specify account_id, account_code, or system_role`);
    }

    let resolvedCostCenterId: string | null = null;
    if (v26) {
      if (Number(account.is_group ?? 0) === 1) {
        throw new Error(
          `GROUP_ACCOUNT_POSTING_FORBIDDEN: cannot post GL line to group account '${account.code}'`,
        );
      }
      const explicitCc =
        typeof line.cost_center_id === 'string' && line.cost_center_id.trim() !== ''
          ? line.cost_center_id.trim()
          : null;
      if (explicitCc) {
        const ccRow = db
          .prepare('SELECT id, is_active, is_group FROM cost_centers WHERE id = ?')
          .get(explicitCc) as { id: string; is_active: number; is_group: number } | undefined;
        if (!ccRow || ccRow.is_active !== 1 || ccRow.is_group !== 0) {
          throw new Error(
            `INVALID_COST_CENTER: '${explicitCc}' not found, inactive, or is a group cost center`,
          );
        }
        resolvedCostCenterId = ccRow.id;
      } else {
        resolvedCostCenterId = defaultBranchCostCenterId;
      }
    }

    totalDebit += line.debit_piasters;
    totalCredit += line.credit_piasters;

    return {
      accountId: account.id,
      costCenterId: resolvedCostCenterId,
      subledgerEntityType: line.subledger_entity_type ?? null,
      subledgerEntityId: line.subledger_entity_id ?? null,
      debitPiasters: line.debit_piasters,
      creditPiasters: line.credit_piasters,
      memo: line.memo ?? null,
    };
  });

  if (totalDebit <= 0 || totalDebit !== totalCredit) {
    throw new Error(
      `UNBALANCED_JOURNAL_ENTRY: debits (${totalDebit}) must equal credits (${totalCredit}) and be > 0`,
    );
  }

  const journalEntryId = `je_${crypto.randomUUID()}`;
  const entryNumber = generateNextEntryNumber(db, datePart);
  const createdAt = new Date().toISOString();

  // Inserting first triggers trg_journal_entries_closed_period if period status = 'closed'.
  db.prepare(
    `INSERT INTO journal_entries (
      id, branch_id, period_id, entry_number, entry_date, description,
      reference_type, reference_id, reversal_of_entry_id, idempotency_key,
      created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    journalEntryId,
    params.branchId,
    periodId,
    entryNumber,
    datePart,
    params.description,
    params.referenceType ?? 'manual',
    params.referenceId ?? journalEntryId,
    params.reversalOfEntryId ?? null,
    params.idempotencyKey,
    params.createdBy ?? 'user_owner_default',
    createdAt,
  );

  if (v26) {
    const insertLineStmt = db.prepare(
      `INSERT INTO journal_lines (
        id, journal_entry_id, account_id, cost_center_id, subledger_entity_type, subledger_entity_id,
        debit_piasters, credit_piasters, memo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const resolved of resolvedLines) {
      insertLineStmt.run(
        `jl_${crypto.randomUUID()}`,
        journalEntryId,
        resolved.accountId,
        resolved.costCenterId,
        resolved.subledgerEntityType,
        resolved.subledgerEntityId,
        resolved.debitPiasters,
        resolved.creditPiasters,
        resolved.memo,
      );
    }
  } else {
    const insertLineStmt = db.prepare(
      `INSERT INTO journal_lines (
        id, journal_entry_id, account_id, subledger_entity_type, subledger_entity_id,
        debit_piasters, credit_piasters, memo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const resolved of resolvedLines) {
      insertLineStmt.run(
        `jl_${crypto.randomUUID()}`,
        journalEntryId,
        resolved.accountId,
        resolved.subledgerEntityType,
        resolved.subledgerEntityId,
        resolved.debitPiasters,
        resolved.creditPiasters,
        resolved.memo,
      );
    }
  }

  return {
    journal_entry_id: journalEntryId,
    entry_number: entryNumber,
    branch_id: params.branchId,
    period_id: periodId,
    entry_date: datePart,
    total_debit_piasters: totalDebit,
    total_credit_piasters: totalCredit,
    line_count: resolvedLines.length,
  };
}
