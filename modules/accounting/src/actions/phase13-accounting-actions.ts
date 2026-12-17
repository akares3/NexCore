import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertOwnerOrDelegatedCapability,
  defineAction,
  verifyDbUserPinWithLockout,
  type ActionTransactionContext,
} from '@nexcore/core';
import { ensureV26Schema, isV27SchemaApplied } from '@nexcore/database';
import {
  ensureFiscalYearForDate,
  getAccountById,
  getAccountBySystemRole,
  parseIsoYearMonth,
  postBalancedJournalEntry,
  resolveDefaultCostCenterId,
  resolvePeriodIdForEntry,
  resolveSelectableCashOrCustodyAccount,
  verifyAccountingChartIntegrity,
  type AccountType,
  type JournalLineInput,
  type SubledgerEntityType,
} from '../tax-and-rounding.js';
import type { ExpensePaymentAccountRole } from './accounting-actions.js';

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
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  const trimmed = val.trim();
  return trimmed === '' ? undefined : trimmed;
}

function requireInt(obj: Record<string, unknown>, field: string, actionName: string): number {
  const raw = obj[field];
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${actionName}.${field} must be an integer`);
  }
  return parsed;
}

function optionalInt(obj: Record<string, unknown>, field: string): number | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${field} must be an integer`);
  }
  return parsed;
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean {
  const val = obj[field];
  return val === true || val === 1 || val === '1' || val === 'true';
}

function optionalBooleanDefault(
  obj: Record<string, unknown>,
  field: string,
  defaultValue: boolean,
): boolean {
  const val = obj[field];
  if (val === undefined || val === null) {
    return defaultValue;
  }
  if (val === true || val === 1 || val === '1' || val === 'true') {
    return true;
  }
  if (val === false || val === 0 || val === '0' || val === 'false') {
    return false;
  }
  throw new Error(`${field} must be a boolean`);
}

function parseArrayInput(raw: unknown, field: string, actionName: string): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  }
  throw new Error(`${actionName}.${field} must be an array`);
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function lastDayOfMonthIso(year: number, month: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function diffCalendarDays(startIso: string, endIso: string): number {
  const s = Date.parse(`${startIso}T00:00:00Z`);
  const e = Date.parse(`${endIso}T00:00:00Z`);
  return Math.round((e - s) / 86_400_000);
}

const VALID_ACCOUNT_TYPES = new Set<AccountType>([
  'asset',
  'liability',
  'equity',
  'revenue',
  'expense',
]);

const VALID_SUBLEDGER_TYPES = new Set<SubledgerEntityType>([
  'supplier',
  'customer',
  'courier',
  'employee',
  'bank',
  'tax_authority',
]);

const VALID_PAYMENT_ACCOUNT_ROLES = new Set<ExpensePaymentAccountRole>([
  'cash_drawer',
  'main_safe',
  'bank_card_pos',
  'mobile_wallet',
  'instapay',
]);

export function validateLeafCostCenterOrThrow(db: DatabaseSync, costCenterId: string): string {
  const row = db
    .prepare('SELECT id, is_active, is_group FROM cost_centers WHERE id = ?')
    .get(costCenterId) as { id: string; is_active: number; is_group: number } | undefined;
  if (!row || row.is_active !== 1 || row.is_group !== 0) {
    throw new Error(
      `INVALID_COST_CENTER: '${costCenterId}' not found, inactive, or is a group cost center`,
    );
  }
  return row.id;
}

function generateSequentialVoucherNumber(
  db: DatabaseSync,
  tableName: 'journal_vouchers' | 'payment_entries' | 'period_closing_vouchers',
  prefix: 'JV' | 'PE' | 'PCV',
  dateIso: string,
): string {
  const { year, month } = parseIsoYearMonth(dateIso);
  const ym = `${String(year)}${String(month).padStart(2, '0')}`;
  const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${tableName}`).get() as
    | { cnt: number }
    | undefined;
  let seq = Number(countRow?.cnt ?? 0) + 1;
  let candidate = `${prefix}-${ym}-${String(seq).padStart(6, '0')}`;
  while (
    db.prepare(`SELECT 1 FROM ${tableName} WHERE voucher_number = ?`).get(candidate) !== undefined
  ) {
    seq += 1;
    candidate = `${prefix}-${ym}-${String(seq).padStart(6, '0')}`;
  }
  return candidate;
}

function generateAmendedVoucherNumber(
  db: DatabaseSync,
  tableName: 'journal_vouchers' | 'payment_entries' | 'period_closing_vouchers',
  originalVoucherNumber: string,
): string {
  const base = originalVoucherNumber.replace(/-\d+$/, '');
  let rev = 1;
  let candidate = `${base}-${String(rev)}`;
  while (
    db.prepare(`SELECT 1 FROM ${tableName} WHERE voucher_number = ?`).get(candidate) !== undefined
  ) {
    rev += 1;
    candidate = `${base}-${String(rev)}`;
  }
  return candidate;
}

export function assertPeriodOpenForDate(db: DatabaseSync, branchId: string, entryDate: string): string {
  const periodId = resolvePeriodIdForEntry(db, branchId, entryDate);
  const row = db
    .prepare('SELECT id, status, year, month FROM accounting_periods WHERE id = ?')
    .get(periodId) as { id: string; status: 'open' | 'closed'; year: number; month: number };
  if (row.status === 'closed') {
    throw new Error(
      `PERIOD_CLOSED: accounting period ${String(row.year)}-${String(row.month).padStart(2, '0')} for branch '${branchId}' is closed`,
    );
  }
  return periodId;
}

export function postReversalForJournalEntry(
  db: DatabaseSync,
  params: {
    originalJournalEntryId: string;
    branchId: string;
    reversalDate?: string;
    periodId?: string;
    referenceType: string;
    referenceId: string;
    description: string;
    idempotencyKey: string;
    createdBy: string;
  },
): { journal_entry_id: string; entry_number: string; entry_date: string } {
  const origJe = db
    .prepare('SELECT id, branch_id, period_id, entry_date, entry_number FROM journal_entries WHERE id = ?')
    .get(params.originalJournalEntryId) as
    | { id: string; branch_id: string; period_id: string; entry_date: string; entry_number: string }
    | undefined;
  if (!origJe) {
    throw new Error(`REVERSAL_TARGET_NOT_FOUND: '${params.originalJournalEntryId}'`);
  }

  const alreadyReversed = db
    .prepare('SELECT id FROM journal_entries WHERE reversal_of_entry_id = ? LIMIT 1')
    .get(origJe.id) as { id: string } | undefined;
  if (alreadyReversed) {
    throw new Error(
      `ALREADY_REVERSED: journal entry '${origJe.id}' was already reversed by '${alreadyReversed.id}'`,
    );
  }

  const reversalDate = params.reversalDate ?? origJe.entry_date;
  const targetPeriodId = params.periodId ?? assertPeriodOpenForDate(db, params.branchId, reversalDate);

  const origLines = db
    .prepare(
      `SELECT account_id, cost_center_id, subledger_entity_type, subledger_entity_id,
              debit_piasters, credit_piasters, memo
       FROM journal_lines
       WHERE journal_entry_id = ?
       ORDER BY rowid ASC`,
    )
    .all(origJe.id) as Array<{
    account_id: string;
    cost_center_id: string | null;
    subledger_entity_type: SubledgerEntityType | null;
    subledger_entity_id: string | null;
    debit_piasters: number;
    credit_piasters: number;
    memo: string | null;
  }>;

  if (origLines.length < 2) {
    throw new Error(`REVERSAL_TARGET_INVALID: journal entry '${origJe.id}' has fewer than 2 lines`);
  }

  const reversalLines: JournalLineInput[] = origLines.map((l) => ({
    account_id: l.account_id,
    cost_center_id: l.cost_center_id,
    subledger_entity_type: l.subledger_entity_type,
    subledger_entity_id: l.subledger_entity_id,
    debit_piasters: Number(l.credit_piasters),
    credit_piasters: Number(l.debit_piasters),
    memo: l.memo ? `Reversal: ${l.memo}` : `Reversal of ${origJe.entry_number}`,
  }));

  const posted = postBalancedJournalEntry(db, {
    branchId: params.branchId,
    periodId: targetPeriodId,
    entryDate: reversalDate,
    description: params.description,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    reversalOfEntryId: origJe.id,
    idempotencyKey: params.idempotencyKey,
    createdBy: params.createdBy,
    lines: reversalLines,
  });

  return {
    journal_entry_id: posted.journal_entry_id,
    entry_number: posted.entry_number,
    entry_date: posted.entry_date,
  };
}

function parseJournalLineInputs(
  rawLines: unknown,
  actionName: string,
): { lines: JournalLineInput[]; totalDebit: number; totalCredit: number } {
  const arr = parseArrayInput(rawLines, 'lines', actionName);
  if (arr.length < 2) {
    throw new Error(`${actionName}.lines requires at least 2 journal lines`);
  }
  let totalDebit = 0;
  let totalCredit = 0;

  const lines: JournalLineInput[] = arr.map((item, idx) => {
    const rec = asRecord(item, `${actionName}.lines[${idx}]`);
    const accountId = optionalString(rec, 'account_id');
    const accountCode = optionalString(rec, 'account_code');
    const systemRole = optionalString(rec, 'system_role');
    if (!accountId && !accountCode && !systemRole) {
      throw new Error(
        `${actionName}.lines[${idx}] requires account_id, account_code, or system_role`,
      );
    }
    const subType = optionalString(rec, 'subledger_entity_type');
    if (subType && !VALID_SUBLEDGER_TYPES.has(subType as SubledgerEntityType)) {
      throw new Error(`Invalid subledger_entity_type: '${subType}'`);
    }
    const debitPiasters =
      rec['debit_piasters'] === undefined
        ? 0
        : requireInt(rec, 'debit_piasters', `${actionName}.lines[${idx}]`);
    const creditPiasters =
      rec['credit_piasters'] === undefined
        ? 0
        : requireInt(rec, 'credit_piasters', `${actionName}.lines[${idx}]`);
    if (debitPiasters < 0 || creditPiasters < 0) {
      throw new Error(`${actionName}.lines[${idx}] debit/credit must be >= 0`);
    }
    if (debitPiasters > 0 && creditPiasters > 0) {
      throw new Error(`${actionName}.lines[${idx}] cannot have both debit > 0 and credit > 0`);
    }
    if (debitPiasters === 0 && creditPiasters === 0) {
      throw new Error(`${actionName}.lines[${idx}] must have either debit > 0 or credit > 0`);
    }
    totalDebit += debitPiasters;
    totalCredit += creditPiasters;
    return {
      account_id: accountId,
      account_code: accountCode,
      system_role: systemRole,
      cost_center_id: optionalString(rec, 'cost_center_id') ?? null,
      subledger_entity_type: (subType as SubledgerEntityType | undefined) ?? null,
      subledger_entity_id: optionalString(rec, 'subledger_entity_id') ?? null,
      debit_piasters: debitPiasters,
      credit_piasters: creditPiasters,
      memo: optionalString(rec, 'memo') ?? null,
    };
  });

  if (totalDebit <= 0 || totalDebit !== totalCredit) {
    throw new Error(
      `UNBALANCED_JOURNAL_ENTRY: debits (${totalDebit}) must equal credits (${totalCredit}) and be > 0`,
    );
  }
  return { lines, totalDebit, totalCredit };
}

function enforceManualControlAccountGuards(
  ctx: ActionTransactionContext,
  lines: readonly JournalLineInput[],
  allowOverride: boolean,
  overrideReason: string | undefined,
): void {
  let actorRoleCode: string | null = null;
  if (ctx.actorType === 'user' && ctx.actorId) {
    const uRow = ctx.db
      .prepare(
        `SELECT r.code AS role_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(ctx.actorId) as { role_code: string } | undefined;
    actorRoleCode = uRow?.role_code ?? null;
  } else if (ctx.actorType === 'system') {
    actorRoleCode = 'owner';
  }

  for (const line of lines) {
    let resolvedRole = line.system_role ?? null;
    if (!resolvedRole && line.account_id) {
      const accRow = ctx.db
        .prepare('SELECT system_role FROM accounts WHERE id = ?')
        .get(line.account_id) as { system_role: string | null } | undefined;
      resolvedRole = accRow?.system_role ?? null;
    } else if (!resolvedRole && line.account_code) {
      const accRow = ctx.db
        .prepare('SELECT system_role FROM accounts WHERE code = ?')
        .get(line.account_code) as { system_role: string | null } | undefined;
      resolvedRole = accRow?.system_role ?? null;
    }

    if (resolvedRole === 'inventory_asset') {
      const hasOverride =
        actorRoleCode === 'owner' &&
        allowOverride &&
        typeof overrideReason === 'string' &&
        overrideReason.trim().length > 0;
      if (!hasOverride) {
        throw new Error(
          'CONTROL_ACCOUNT_MANUAL_POST_FORBIDDEN: manual entries touching 1210 inventory_asset require owner authority, allow_control_account_override=true, and override_reason',
        );
      }
    }

    if (resolvedRole === 'supplier_payable' || resolvedRole === 'customer_receivable') {
      if (!line.subledger_entity_id || !line.subledger_entity_type) {
        throw new Error(
          `CONTROL_ACCOUNT_SUBLEDGER_REQUIRED: manual entries touching ${resolvedRole} require subledger_entity_type and subledger_entity_id`,
        );
      }
    }
  }
}

// ============================================================
// 1. COA HIERARCHY: accounting.account.tree & accounting.account.create
// ============================================================
export interface AccountTreeInput {
  branch_id?: string;
  as_of_date?: string;
  exclude_closing?: boolean;
}

export interface AccountTreeNode {
  id: string;
  code: string;
  name: string;
  account_type: AccountType;
  system_role: string | null;
  parent_account_id: string | null;
  is_group: 0 | 1;
  is_active: 0 | 1;
  debit_piasters: number;
  credit_piasters: number;
  net_balance_piasters: number;
  children: AccountTreeNode[];
}

export interface AccountTreeOutput {
  branch_id: string;
  as_of_date: string | null;
  exclude_closing: boolean;
  total_debit_piasters: number;
  total_credit_piasters: number;
  is_balanced: boolean;
  roots: AccountTreeNode[];
}

export const accountingAccountTreeAction = defineAction<AccountTreeInput, AccountTreeOutput>({
  name: 'accounting.account.tree',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description:
    'Return hierarchical Chart of Accounts tree with exact rolled-up debit, credit, and net balances per group node',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'account',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.account.tree');
    const asOfRaw = optionalString(obj, 'as_of_date');
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      as_of_date: asOfRaw ? parseIsoYearMonth(asOfRaw).datePart : undefined,
      exclude_closing: optionalBoolean(obj, 'exclude_closing'),
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    verifyAccountingChartIntegrity(ctx.db);

    const accounts = ctx.db
      .prepare(
        `SELECT id, code, name, account_type, system_role, is_active, parent_account_id, is_group
         FROM accounts
         ORDER BY code ASC`,
      )
      .all() as Array<{
      id: string;
      code: string;
      name: string;
      account_type: AccountType;
      system_role: string | null;
      is_active: 0 | 1;
      parent_account_id: string | null;
      is_group: 0 | 1;
    }>;

    const excludeClosingBit = input.exclude_closing ? 1 : 0;
    const balanceRows = ctx.db
      .prepare(
        `SELECT jl.account_id,
                COALESCE(SUM(jl.debit_piasters), 0) AS debit_piasters,
                COALESCE(SUM(jl.credit_piasters), 0) AS credit_piasters
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE (? IS NULL OR je.branch_id = ?)
           AND (? IS NULL OR je.entry_date <= ?)
           AND (? = 0 OR COALESCE(je.reference_type, '') NOT IN ('period_close', 'period_closing_voucher', 'period_close_reversal', 'period_closing_voucher_reversal'))
         GROUP BY jl.account_id`,
      )
      .all(
        input.branch_id ?? null,
        input.branch_id ?? null,
        input.as_of_date ?? null,
        input.as_of_date ?? null,
        excludeClosingBit,
      ) as Array<{ account_id: string; debit_piasters: number; credit_piasters: number }>;

    const rawTotals = new Map<string, { debit: number; credit: number }>();
    let totalDebit = 0;
    let totalCredit = 0;
    for (const row of balanceRows) {
      const d = Number(row.debit_piasters);
      const c = Number(row.credit_piasters);
      rawTotals.set(row.account_id, { debit: d, credit: c });
      totalDebit += d;
      totalCredit += c;
    }

    const nodeMap = new Map<string, AccountTreeNode>();
    for (const acc of accounts) {
      const bal = rawTotals.get(acc.id) ?? { debit: 0, credit: 0 };
      const isNormalDebit = acc.account_type === 'asset' || acc.account_type === 'expense';
      nodeMap.set(acc.id, {
        id: acc.id,
        code: acc.code,
        name: acc.name,
        account_type: acc.account_type,
        system_role: acc.system_role,
        parent_account_id: acc.parent_account_id,
        is_group: acc.is_group,
        is_active: acc.is_active,
        debit_piasters: bal.debit,
        credit_piasters: bal.credit,
        net_balance_piasters: isNormalDebit ? bal.debit - bal.credit : bal.credit - bal.debit,
        children: [],
      });
    }

    const roots: AccountTreeNode[] = [];
    for (const node of nodeMap.values()) {
      if (node.parent_account_id && nodeMap.has(node.parent_account_id)) {
        nodeMap.get(node.parent_account_id)!.children.push(node);
      } else {
        roots.push(node);
      }
    }

    const rollup = (node: AccountTreeNode): void => {
      if (node.children.length === 0) {
        return;
      }
      let sumDebit = node.debit_piasters;
      let sumCredit = node.credit_piasters;
      let sumNet = node.is_group === 1 ? 0 : node.net_balance_piasters;
      for (const child of node.children) {
        rollup(child);
        sumDebit += child.debit_piasters;
        sumCredit += child.credit_piasters;
        sumNet += child.net_balance_piasters;
      }
      node.debit_piasters = sumDebit;
      node.credit_piasters = sumCredit;
      node.net_balance_piasters = sumNet;
    };

    for (const root of roots) {
      rollup(root);
    }

    return {
      branch_id: input.branch_id ?? 'all',
      as_of_date: input.as_of_date ?? null,
      exclude_closing: Boolean(input.exclude_closing),
      total_debit_piasters: totalDebit,
      total_credit_piasters: totalCredit,
      is_balanced: totalDebit === totalCredit,
      roots,
    };
  },
});

export interface AccountCreateInput {
  id?: string;
  code: string;
  name: string;
  account_type?: AccountType;
  parent_account_id: string;
  is_group: 0 | 1;
}

export interface AccountCreateOutput {
  account_id: string;
  code: string;
  name: string;
  account_type: AccountType;
  parent_account_id: string;
  is_group: 0 | 1;
  is_active: 1;
}

export const accountingAccountCreateAction = defineAction<AccountCreateInput, AccountCreateOutput>({
  name: 'accounting.account.create',
  module: 'accounting',
  permissionCode: 'accounting.period.manage',
  description:
    'Create a new leaf or group account under an existing parent group account with matching account_type',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'account',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.account.create');
    const accTypeRaw = optionalString(obj, 'account_type');
    if (accTypeRaw && !VALID_ACCOUNT_TYPES.has(accTypeRaw as AccountType)) {
      throw new Error(`Invalid account_type: '${accTypeRaw}'`);
    }
    const isGroup = optionalBoolean(obj, 'is_group') ? 1 : 0;
    return {
      id: optionalString(obj, 'id'),
      code: requireString(obj, 'code', 'accounting.account.create'),
      name: requireString(obj, 'name', 'accounting.account.create'),
      account_type: accTypeRaw as AccountType | undefined,
      parent_account_id: requireString(obj, 'parent_account_id', 'accounting.account.create'),
      is_group: isGroup,
    };
  },
  getEntityId(_input, output) {
    return output.account_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.coa.manage', 'accounting.account.create');

    const parent = ctx.db
      .prepare(
        `SELECT id, code, account_type, is_group, is_active, parent_account_id
         FROM accounts
         WHERE id = ?`,
      )
      .get(input.parent_account_id) as
      | {
          id: string;
          code: string;
          account_type: AccountType;
          is_group: number;
          is_active: number;
          parent_account_id: string | null;
        }
      | undefined;

    if (!parent || parent.is_active !== 1) {
      throw new Error(`PARENT_ACCOUNT_NOT_FOUND: '${input.parent_account_id}'`);
    }
    if (parent.is_group !== 1) {
      throw new Error(
        `PARENT_ACCOUNT_NOT_GROUP: parent '${parent.code}' (${parent.id}) must have is_group = 1`,
      );
    }

    const accountType = input.account_type ?? parent.account_type;
    if (accountType !== parent.account_type) {
      throw new Error(
        `ACCOUNT_TYPE_MISMATCH: child account_type '${accountType}' must match parent '${parent.account_type}'`,
      );
    }

    const duplicateCode = ctx.db
      .prepare('SELECT id FROM accounts WHERE code = ?')
      .get(input.code) as { id: string } | undefined;
    if (duplicateCode) {
      throw new Error(`ACCOUNT_CODE_EXISTS: account code '${input.code}' already exists`);
    }

    const accountId = input.id ?? `acc_${input.code.replace(/[^a-zA-Z0-9_]/g, '_')}`;
    const duplicateId = ctx.db
      .prepare('SELECT id FROM accounts WHERE id = ?')
      .get(accountId) as { id: string } | undefined;
    if (duplicateId) {
      throw new Error(`ACCOUNT_ID_EXISTS: account id '${accountId}' already exists`);
    }

    // Cycle safety check along ancestor chain
    const visited = new Set<string>([accountId]);
    let cursor: string | null = parent.id;
    while (cursor) {
      if (visited.has(cursor)) {
        throw new Error(`ACCOUNT_CYCLE_DETECTED: circular parent_account_id chain at '${cursor}'`);
      }
      visited.add(cursor);
      const anc = ctx.db
        .prepare('SELECT parent_account_id FROM accounts WHERE id = ?')
        .get(cursor) as { parent_account_id: string | null } | undefined;
      cursor = anc?.parent_account_id ?? null;
    }

    ctx.db
      .prepare(
        `INSERT INTO accounts (
          id, code, name, account_type, system_role, is_active, parent_account_id, is_group
        ) VALUES (?, ?, ?, ?, NULL, 1, ?, ?)`,
      )
      .run(accountId, input.code, input.name, accountType, parent.id, input.is_group);

    return {
      account_id: accountId,
      code: input.code,
      name: input.name,
      account_type: accountType,
      parent_account_id: parent.id,
      is_group: input.is_group,
      is_active: 1,
    };
  },
});

// ============================================================
// 2. COST CENTERS: accounting.costCenter.list & accounting.costCenter.create
// ============================================================
export interface CostCenterRecord {
  id: string;
  branch_id: string | null;
  code: string;
  name: string;
  parent_cost_center_id: string | null;
  is_group: 0 | 1;
  is_default: 0 | 1;
  is_active: 0 | 1;
  created_at: string;
}

export interface CostCenterListInput {
  branch_id?: string;
  include_groups: boolean;
  include_inactive: boolean;
}

export interface CostCenterListOutput {
  cost_centers: CostCenterRecord[];
}

export const accountingCostCenterListAction = defineAction<
  CostCenterListInput,
  CostCenterListOutput
>({
  name: 'accounting.costCenter.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List active cost centers optionally filtered by branch_id and group visibility',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'cost_center',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.costCenter.list');
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      include_groups: optionalBooleanDefault(obj, 'include_groups', true),
      include_inactive: optionalBoolean(obj, 'include_inactive'),
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!input.include_inactive) {
      clauses.push('is_active = 1');
    }
    if (!input.include_groups) {
      clauses.push('is_group = 0');
    }
    if (input.branch_id) {
      if (input.include_groups) {
        clauses.push('(branch_id = ? OR (branch_id IS NULL AND is_group = 1))');
      } else {
        clauses.push('branch_id = ?');
      }
      params.push(input.branch_id);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT id, branch_id, code, name, parent_cost_center_id, is_group, is_default, is_active, created_at
         FROM cost_centers
         ${whereSql}
         ORDER BY is_group DESC, is_default DESC, code ASC`,
      )
      .all(...params) as unknown as CostCenterRecord[];

    return { cost_centers: rows };
  },
});

export interface CostCenterCreateInput {
  id?: string;
  code: string;
  name: string;
  branch_id?: string | null;
  parent_cost_center_id?: string | null;
  is_group: 0 | 1;
  is_default: 0 | 1;
}

export interface CostCenterCreateOutput {
  cost_center_id: string;
  code: string;
  name: string;
  branch_id: string | null;
  parent_cost_center_id: string | null;
  is_group: 0 | 1;
  is_default: 0 | 1;
  is_active: 1;
  created_at: string;
}

export const accountingCostCenterCreateAction = defineAction<
  CostCenterCreateInput,
  CostCenterCreateOutput
>({
  name: 'accounting.costCenter.create',
  module: 'accounting',
  permissionCode: 'accounting.period.manage',
  description: 'Create a group or leaf cost center optionally linked to a branch as default',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'cost_center',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.costCenter.create');
    const isGroup = optionalBoolean(obj, 'is_group') ? 1 : 0;
    const isDefault = optionalBoolean(obj, 'is_default') ? 1 : 0;
    return {
      id: optionalString(obj, 'id'),
      code: requireString(obj, 'code', 'accounting.costCenter.create'),
      name: requireString(obj, 'name', 'accounting.costCenter.create'),
      branch_id: optionalString(obj, 'branch_id') ?? null,
      parent_cost_center_id: optionalString(obj, 'parent_cost_center_id') ?? null,
      is_group: isGroup,
      is_default: isDefault,
    };
  },
  getEntityId(_input, output) {
    return output.cost_center_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.coa.manage', 'accounting.costCenter.create');

    if (input.is_default === 1 && (input.is_group === 1 || !input.branch_id)) {
      throw new Error(
        'INVALID_DEFAULT_COST_CENTER: default cost center must be a non-group cost center assigned to a branch_id',
      );
    }

    if (input.branch_id) {
      const branch = ctx.db
        .prepare('SELECT id FROM branches WHERE id = ?')
        .get(input.branch_id) as { id: string } | undefined;
      if (!branch) {
        throw new Error(`BRANCH_NOT_FOUND: '${input.branch_id}'`);
      }
    }

    const dupCode = ctx.db
      .prepare('SELECT id FROM cost_centers WHERE code = ?')
      .get(input.code) as { id: string } | undefined;
    if (dupCode) {
      throw new Error(`COST_CENTER_CODE_EXISTS: cost center code '${input.code}' already exists`);
    }

    const ccId = input.id ?? `cc_${crypto.randomUUID()}`;
    let parentId = input.parent_cost_center_id ?? null;
    if (!parentId && ccId !== 'cc_root') {
      const rootRow = ctx.db
        .prepare("SELECT id FROM cost_centers WHERE id = 'cc_root' AND is_active = 1 AND is_group = 1")
        .get() as { id: string } | undefined;
      parentId = rootRow?.id ?? null;
    }

    if (parentId) {
      const parentRow = ctx.db
        .prepare('SELECT id, is_group, is_active FROM cost_centers WHERE id = ?')
        .get(parentId) as { id: string; is_group: number; is_active: number } | undefined;
      if (!parentRow || parentRow.is_active !== 1 || parentRow.is_group !== 1) {
        throw new Error(
          `INVALID_PARENT_COST_CENTER: parent '${parentId}' must exist, be active, and have is_group = 1`,
        );
      }
      const visited = new Set<string>([ccId]);
      let cursor: string | null = parentRow.id;
      while (cursor) {
        if (visited.has(cursor)) {
          throw new Error(`COST_CENTER_CYCLE_DETECTED: circular parent chain at '${cursor}'`);
        }
        visited.add(cursor);
        const anc = ctx.db
          .prepare('SELECT parent_cost_center_id FROM cost_centers WHERE id = ?')
          .get(cursor) as { parent_cost_center_id: string | null } | undefined;
        cursor = anc?.parent_cost_center_id ?? null;
      }
    }

    if (input.is_default === 1 && input.branch_id) {
      ctx.db
        .prepare('UPDATE cost_centers SET is_default = 0 WHERE branch_id = ? AND is_default = 1')
        .run(input.branch_id);
    }

    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO cost_centers (
          id, branch_id, code, name, parent_cost_center_id, is_group, is_default, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        ccId,
        input.branch_id ?? null,
        input.code,
        input.name,
        parentId,
        input.is_group,
        input.is_default,
        createdAt,
      );

    return {
      cost_center_id: ccId,
      code: input.code,
      name: input.name,
      branch_id: input.branch_id ?? null,
      parent_cost_center_id: parentId,
      is_group: input.is_group,
      is_default: input.is_default,
      is_active: 1,
      created_at: createdAt,
    };
  },
});

// ============================================================
// 3. EXPENSE DOCUMENT LIFECYCLE: submit, cancel, amend
// ============================================================
interface ExpenseDbRow {
  id: string;
  branch_id: string;
  shift_id: string;
  category_id: string;
  amount_piasters: number;
  paid_from_account_role: ExpensePaymentAccountRole;
  approved_by_user_id: string | null;
  notes: string | null;
  journal_entry_id: string | null;
  accounting_status: 'pending' | 'posted' | 'failed';
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  reversal_journal_entry_id: string | null;
  cost_center_id: string | null;
  created_by: string;
  created_at: string;
}

export interface ExpenseSubmitInput {
  expense_id: string;
  entry_date?: string;
  period_id?: string;
  approved_by_user_id?: string;
  cost_center_id?: string;
}

export interface ExpenseSubmitOutput {
  expense_id: string;
  branch_id: string;
  docstatus: 1;
  accounting_status: 'posted';
  journal_entry_id: string;
  amount_piasters: number;
  cost_center_id: string | null;
}

export const accountingExpenseSubmitAction = defineAction<ExpenseSubmitInput, ExpenseSubmitOutput>({
  name: 'accounting.expense.submit',
  module: 'accounting',
  permissionCode: 'accounting.expense.record',
  description:
    'Submit a Draft operational expense (docstatus = 0), enforcing drawer cap and posting balanced GL',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.expense.submit');
    return {
      expense_id: requireString(obj, 'expense_id', 'accounting.expense.submit'),
      entry_date: optionalString(obj, 'entry_date'),
      period_id: optionalString(obj, 'period_id'),
      approved_by_user_id: optionalString(obj, 'approved_by_user_id'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(input) {
    return input.expense_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    verifyAccountingChartIntegrity(ctx.db);

    const exp = ctx.db
      .prepare(
        `SELECT id, branch_id, shift_id, category_id, amount_piasters, paid_from_account_role,
                approved_by_user_id, notes, journal_entry_id, accounting_status,
                docstatus, amended_from, reversal_journal_entry_id, cost_center_id, created_by, created_at
         FROM expenses
         WHERE id = ?`,
      )
      .get(input.expense_id) as ExpenseDbRow | undefined;

    if (!exp) {
      throw new Error(`EXPENSE_NOT_FOUND: '${input.expense_id}'`);
    }
    if (exp.docstatus !== 0) {
      throw new Error(
        `EXPENSE_NOT_DRAFT: expense '${exp.id}' has docstatus=${String(exp.docstatus)}; only draft (0) can be submitted`,
      );
    }

    const branchRow = ctx.db
      .prepare('SELECT id, drawer_expense_max_piasters FROM branches WHERE id = ?')
      .get(exp.branch_id) as { id: string; drawer_expense_max_piasters: number } | undefined;
    if (!branchRow) {
      throw new Error(`BRANCH_NOT_FOUND: '${exp.branch_id}'`);
    }

    const shiftRow = ctx.db
      .prepare('SELECT id, branch_id, cashier_user_id FROM shifts WHERE id = ?')
      .get(exp.shift_id) as { id: string; branch_id: string; cashier_user_id: string } | undefined;
    if (!shiftRow || shiftRow.branch_id !== exp.branch_id) {
      throw new Error(`SHIFT_NOT_FOUND_IN_BRANCH: '${exp.shift_id}'`);
    }

    const categoryRow = ctx.db
      .prepare('SELECT id, name, account_id, is_active FROM expense_categories WHERE id = ?')
      .get(exp.category_id) as
      | { id: string; name: string; account_id: string; is_active: number }
      | undefined;
    if (!categoryRow || categoryRow.is_active !== 1) {
      throw new Error(`EXPENSE_CATEGORY_NOT_FOUND_OR_INACTIVE: '${exp.category_id}'`);
    }

    const effectiveApproverId =
      input.approved_by_user_id ?? exp.approved_by_user_id ?? ctx.overrideByUserId ?? null;
    if (
      exp.paid_from_account_role === 'cash_drawer' &&
      exp.amount_piasters > branchRow.drawer_expense_max_piasters
    ) {
      if (!effectiveApproverId) {
        throw new Error(
          `DRAWER_EXPENSE_CAP_EXCEEDED: ${exp.amount_piasters} exceeds drawer cap ${branchRow.drawer_expense_max_piasters}; manager/owner approved_by_user_id is required`,
        );
      }
      if (effectiveApproverId === shiftRow.cashier_user_id) {
        throw new Error(
          `DRAWER_EXPENSE_APPROVAL_DENIED: SELF_APPROVAL_FORBIDDEN: shift cashier '${shiftRow.cashier_user_id}' cannot approve their own drawer expense`,
        );
      }
      const approver = ctx.db
        .prepare(
          `SELECT u.id, u.is_active, r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ?`,
        )
        .get(effectiveApproverId) as
        | { id: string; is_active: number; role_code: string }
        | undefined;
      if (
        !approver ||
        approver.is_active !== 1 ||
        (approver.role_code !== 'owner' && approver.role_code !== 'manager')
      ) {
        throw new Error(
          `DRAWER_EXPENSE_APPROVAL_DENIED: approver '${effectiveApproverId}' must be an active owner or manager`,
        );
      }
    }

    const expenseAccount = getAccountById(ctx.db, categoryRow.account_id);
    const paymentAccount = getAccountBySystemRole(ctx.db, exp.paid_from_account_role);
    const requestedCc = input.cost_center_id ?? exp.cost_center_id ?? null;
    const resolvedCc = requestedCc
      ? validateLeafCostCenterOrThrow(ctx.db, requestedCc)
      : resolveDefaultCostCenterId(ctx.db, exp.branch_id);

    const entryDate = input.entry_date ?? todayIsoDate();
    const jeResult = postBalancedJournalEntry(ctx.db, {
      branchId: exp.branch_id,
      periodId: input.period_id,
      entryDate,
      description: `Expense (${categoryRow.name})${exp.notes ? `: ${exp.notes}` : ''}`,
      referenceType: 'expense',
      referenceId: exp.id,
      idempotencyKey: ctx.dryRun ? `dry_je_sub_${ctx.idempotencyKey}` : `je_sub_${ctx.idempotencyKey}`,
      createdBy: ctx.actorId ?? 'user_owner_default',
      lines: [
        {
          account_id: expenseAccount.id,
          cost_center_id: resolvedCc,
          debit_piasters: exp.amount_piasters,
          credit_piasters: 0,
          memo: `Expense ${categoryRow.name}`,
        },
        {
          account_id: paymentAccount.id,
          cost_center_id: resolvedCc,
          debit_piasters: 0,
          credit_piasters: exp.amount_piasters,
          memo: `Paid from ${exp.paid_from_account_role}`,
        },
      ],
    });

    ctx.db
      .prepare(
        `UPDATE expenses
         SET docstatus = 1,
             accounting_status = 'posted',
             journal_entry_id = ?,
             approved_by_user_id = ?,
             cost_center_id = ?
         WHERE id = ?`,
      )
      .run(jeResult.journal_entry_id, effectiveApproverId, resolvedCc, exp.id);

    return {
      expense_id: exp.id,
      branch_id: exp.branch_id,
      docstatus: 1,
      accounting_status: 'posted',
      journal_entry_id: jeResult.journal_entry_id,
      amount_piasters: exp.amount_piasters,
      cost_center_id: resolvedCc,
    };
  },
});

export interface ExpenseCancelInput {
  expense_id: string;
  cancel_reason: string;
  reversal_date?: string;
}

export interface ExpenseCancelOutput {
  expense_id: string;
  branch_id: string;
  docstatus: 2;
  original_journal_entry_id: string;
  reversal_journal_entry_id: string;
  cancel_reason: string;
  cancelled_by: string;
  cancelled_at: string;
}

export const accountingExpenseCancelAction = defineAction<ExpenseCancelInput, ExpenseCancelOutput>({
  name: 'accounting.expense.cancel',
  module: 'accounting',
  permissionCode: 'accounting.expense.manage',
  description:
    'Cancel a submitted expense (docstatus = 1 -> 2) by appending an immutable GL reversal entry',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.expense.cancel');
    const revDate = optionalString(obj, 'reversal_date');
    return {
      expense_id: requireString(obj, 'expense_id', 'accounting.expense.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'accounting.expense.cancel'),
      reversal_date: revDate ? parseIsoYearMonth(revDate).datePart : undefined,
    };
  },
  getEntityId(input) {
    return input.expense_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'accounting.expense.cancel');

    const exp = ctx.db
      .prepare(
        `SELECT id, branch_id, docstatus, journal_entry_id, notes
         FROM expenses
         WHERE id = ?`,
      )
      .get(input.expense_id) as
      | {
          id: string;
          branch_id: string;
          docstatus: number;
          journal_entry_id: string | null;
          notes: string | null;
        }
      | undefined;

    if (!exp) {
      throw new Error(`EXPENSE_NOT_FOUND: '${input.expense_id}'`);
    }
    if (exp.docstatus !== 1 || !exp.journal_entry_id) {
      throw new Error(
        `EXPENSE_NOT_SUBMITTED: expense '${exp.id}' has docstatus=${String(exp.docstatus)} and cannot be cancelled`,
      );
    }

    const actorId = ctx.actorId ?? 'user_owner_default';
    const reversal = postReversalForJournalEntry(ctx.db, {
      originalJournalEntryId: exp.journal_entry_id,
      branchId: exp.branch_id,
      reversalDate: input.reversal_date,
      referenceType: 'expense_reversal',
      referenceId: exp.id,
      description: `Cancel expense ${exp.id}: ${input.cancel_reason}`,
      idempotencyKey: ctx.dryRun
        ? `dry_exp_rev_${ctx.idempotencyKey}`
        : `exp_rev_${ctx.idempotencyKey}`,
      createdBy: actorId,
    });

    const cancelledAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE expenses
         SET docstatus = 2,
             reversal_journal_entry_id = ?,
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversal.journal_entry_id, input.cancel_reason, actorId, cancelledAt, exp.id);

    return {
      expense_id: exp.id,
      branch_id: exp.branch_id,
      docstatus: 2,
      original_journal_entry_id: exp.journal_entry_id,
      reversal_journal_entry_id: reversal.journal_entry_id,
      cancel_reason: input.cancel_reason,
      cancelled_by: actorId,
      cancelled_at: cancelledAt,
    };
  },
});

export interface ExpenseAmendInput {
  expense_id: string;
  amount_piasters?: number;
  category_id?: string;
  paid_from_account_role?: ExpensePaymentAccountRole;
  cost_center_id?: string;
  notes?: string;
}

export interface ExpenseAmendOutput {
  expense_id: string;
  amended_from: string;
  branch_id: string;
  shift_id: string;
  category_id: string;
  amount_piasters: number;
  paid_from_account_role: ExpensePaymentAccountRole;
  cost_center_id: string | null;
  docstatus: 0;
  accounting_status: 'pending';
}

export const accountingExpenseAmendAction = defineAction<ExpenseAmendInput, ExpenseAmendOutput>({
  name: 'accounting.expense.amend',
  module: 'accounting',
  permissionCode: 'accounting.expense.record',
  description: 'Amend a cancelled expense (docstatus = 2) into a new editable Draft (docstatus = 0)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.expense.amend');
    const amount = optionalInt(obj, 'amount_piasters');
    if (amount !== undefined && amount <= 0) {
      throw new Error('accounting.expense.amend.amount_piasters must be > 0');
    }
    const roleRaw = optionalString(obj, 'paid_from_account_role');
    if (roleRaw && !VALID_PAYMENT_ACCOUNT_ROLES.has(roleRaw as ExpensePaymentAccountRole)) {
      throw new Error(`Invalid paid_from_account_role: '${roleRaw}'`);
    }
    return {
      expense_id: requireString(obj, 'expense_id', 'accounting.expense.amend'),
      amount_piasters: amount,
      category_id: optionalString(obj, 'category_id'),
      paid_from_account_role: roleRaw as ExpensePaymentAccountRole | undefined,
      cost_center_id: optionalString(obj, 'cost_center_id'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.expense_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'accounting.expense.amend');

    const orig = ctx.db
      .prepare(
        `SELECT id, branch_id, shift_id, category_id, amount_piasters, paid_from_account_role,
                approved_by_user_id, notes, docstatus, cost_center_id
         FROM expenses
         WHERE id = ?`,
      )
      .get(input.expense_id) as ExpenseDbRow | undefined;

    if (!orig) {
      throw new Error(`EXPENSE_NOT_FOUND: '${input.expense_id}'`);
    }
    if (orig.docstatus !== 2) {
      throw new Error(
        `EXPENSE_NOT_CANCELLED: only cancelled expenses (docstatus = 2) can be amended (found docstatus=${String(orig.docstatus)})`,
      );
    }

    const nextCategoryId = input.category_id ?? orig.category_id;
    const catRow = ctx.db
      .prepare('SELECT id, is_active FROM expense_categories WHERE id = ?')
      .get(nextCategoryId) as { id: string; is_active: number } | undefined;
    if (!catRow || catRow.is_active !== 1) {
      throw new Error(`EXPENSE_CATEGORY_NOT_FOUND_OR_INACTIVE: '${nextCategoryId}'`);
    }

    const nextAmount = input.amount_piasters ?? orig.amount_piasters;
    const nextRole = input.paid_from_account_role ?? orig.paid_from_account_role;
    const nextNotes = input.notes !== undefined ? input.notes : orig.notes;
    const nextCcRaw = input.cost_center_id ?? orig.cost_center_id;
    const nextCc = nextCcRaw ? validateLeafCostCenterOrThrow(ctx.db, nextCcRaw) : null;

    const newExpenseId = `exp_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO expenses (
          id, branch_id, shift_id, category_id, amount_piasters, paid_from_account_role,
          approved_by_user_id, notes, journal_entry_id, accounting_status,
          docstatus, amended_from, cost_center_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, 'pending', 0, ?, ?, ?, ?, ?)`,
      )
      .run(
        newExpenseId,
        orig.branch_id,
        orig.shift_id,
        nextCategoryId,
        nextAmount,
        nextRole,
        nextNotes ?? null,
        orig.id,
        nextCc,
        ctx.dryRun ? `dry_amend_${ctx.idempotencyKey}` : `amend_${ctx.idempotencyKey}`,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    return {
      expense_id: newExpenseId,
      amended_from: orig.id,
      branch_id: orig.branch_id,
      shift_id: orig.shift_id,
      category_id: nextCategoryId,
      amount_piasters: nextAmount,
      paid_from_account_role: nextRole,
      cost_center_id: nextCc,
      docstatus: 0,
      accounting_status: 'pending',
    };
  },
});

// ============================================================
// 4. MANUAL JOURNAL VOUCHERS: create, submit, cancel, amend, list
// ============================================================
interface JournalVoucherDbRow {
  id: string;
  voucher_number: string;
  branch_id: string;
  entry_date: string;
  description: string;
  cost_center_id: string | null;
  lines_json: string;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  posted_journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  cancel_reason: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  created_by: string;
  created_at: string;
  submitted_at: string | null;
}

export interface JournalVoucherCreateInput {
  branch_id: string;
  entry_date?: string;
  description: string;
  cost_center_id?: string;
  lines: JournalLineInput[];
  save_as_draft: boolean;
  allow_control_account_override: boolean;
  override_reason?: string;
}

export interface JournalVoucherCreateOutput {
  journal_voucher_id: string;
  voucher_number: string;
  branch_id: string;
  entry_date: string;
  description: string;
  cost_center_id: string | null;
  docstatus: 0 | 1;
  posted_journal_entry_id: string | null;
  total_debit_piasters: number;
  total_credit_piasters: number;
  line_count: number;
}

function submitJournalVoucherInternal(
  ctx: ActionTransactionContext,
  voucher: JournalVoucherDbRow,
  allowOverride: boolean,
  overrideReason: string | undefined,
  idempotencySuffix: string,
): { journal_entry_id: string; total_debit_piasters: number; total_credit_piasters: number; line_count: number } {
  const parsedRaw = JSON.parse(voucher.lines_json) as unknown;
  const { lines } = parseJournalLineInputs(parsedRaw, 'accounting.journalVoucher.submit');

  const effectiveLines: JournalLineInput[] = lines.map((line) => ({
    ...line,
    cost_center_id: line.cost_center_id ?? voucher.cost_center_id ?? null,
  }));

  enforceManualControlAccountGuards(ctx, effectiveLines, allowOverride, overrideReason);

  const posted = postBalancedJournalEntry(ctx.db, {
    branchId: voucher.branch_id,
    entryDate: voucher.entry_date,
    description: `${voucher.voucher_number}: ${voucher.description}`,
    referenceType: 'journal_voucher',
    referenceId: voucher.id,
    idempotencyKey: ctx.dryRun ? `dry_jv_${idempotencySuffix}` : `jv_${idempotencySuffix}`,
    createdBy: ctx.actorId ?? 'user_owner_default',
    lines: effectiveLines,
  });

  const submittedAt = new Date().toISOString();
  ctx.db
    .prepare(
      `UPDATE journal_vouchers
       SET docstatus = 1,
           posted_journal_entry_id = ?,
           submitted_at = ?
       WHERE id = ?`,
    )
    .run(posted.journal_entry_id, submittedAt, voucher.id);

  return {
    journal_entry_id: posted.journal_entry_id,
    total_debit_piasters: posted.total_debit_piasters,
    total_credit_piasters: posted.total_credit_piasters,
    line_count: posted.line_count,
  };
}

export const accountingJournalVoucherCreateAction = defineAction<
  JournalVoucherCreateInput,
  JournalVoucherCreateOutput
>({
  name: 'accounting.journalVoucher.create',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Create a manual Journal Voucher (instant submit by default, or save_as_draft=true for Draft docstatus=0)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'journal_voucher',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.journalVoucher.create');
    const entryDateRaw = optionalString(obj, 'entry_date');
    const { lines } = parseJournalLineInputs(obj['lines'], 'accounting.journalVoucher.create');
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.journalVoucher.create'),
      entry_date: entryDateRaw ? parseIsoYearMonth(entryDateRaw).datePart : undefined,
      description: requireString(obj, 'description', 'accounting.journalVoucher.create'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
      lines,
      save_as_draft: optionalBoolean(obj, 'save_as_draft'),
      allow_control_account_override: optionalBoolean(obj, 'allow_control_account_override'),
      override_reason: optionalString(obj, 'override_reason'),
    };
  },
  getEntityId(_input, output) {
    return output.journal_voucher_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    verifyAccountingChartIntegrity(ctx.db);

    const resolvedCc = input.cost_center_id
      ? validateLeafCostCenterOrThrow(ctx.db, input.cost_center_id)
      : resolveDefaultCostCenterId(ctx.db, input.branch_id);

    const voucherId = `jv_${crypto.randomUUID()}`;
    const entryDate = input.entry_date ?? todayIsoDate();
    const voucherNumber = generateSequentialVoucherNumber(
      ctx.db,
      'journal_vouchers',
      'JV',
      entryDate,
    );
    const createdAt = new Date().toISOString();
    const actorId = ctx.actorId ?? 'user_owner_default';
    const linesJson = JSON.stringify(input.lines);

    ctx.db
      .prepare(
        `INSERT INTO journal_vouchers (
          id, voucher_number, branch_id, entry_date, description, cost_center_id, lines_json,
          docstatus, amended_from, posted_journal_entry_id, reversal_journal_entry_id,
          idempotency_key, created_by, created_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?, ?, NULL)`,
      )
      .run(
        voucherId,
        voucherNumber,
        input.branch_id,
        entryDate,
        input.description,
        resolvedCc,
        linesJson,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        actorId,
        createdAt,
      );

    const totalDebit = input.lines.reduce((s, l) => s + l.debit_piasters, 0);
    const totalCredit = input.lines.reduce((s, l) => s + l.credit_piasters, 0);

    if (input.save_as_draft) {
      return {
        journal_voucher_id: voucherId,
        voucher_number: voucherNumber,
        branch_id: input.branch_id,
        entry_date: entryDate,
        description: input.description,
        cost_center_id: resolvedCc,
        docstatus: 0,
        posted_journal_entry_id: null,
        total_debit_piasters: totalDebit,
        total_credit_piasters: totalCredit,
        line_count: input.lines.length,
      };
    }

    const row = ctx.db
      .prepare('SELECT * FROM journal_vouchers WHERE id = ?')
      .get(voucherId) as unknown as JournalVoucherDbRow;
    const submitted = submitJournalVoucherInternal(
      ctx,
      row,
      input.allow_control_account_override,
      input.override_reason,
      ctx.idempotencyKey,
    );

    return {
      journal_voucher_id: voucherId,
      voucher_number: voucherNumber,
      branch_id: input.branch_id,
      entry_date: entryDate,
      description: input.description,
      cost_center_id: resolvedCc,
      docstatus: 1,
      posted_journal_entry_id: submitted.journal_entry_id,
      total_debit_piasters: submitted.total_debit_piasters,
      total_credit_piasters: submitted.total_credit_piasters,
      line_count: submitted.line_count,
    };
  },
});

export interface JournalVoucherSubmitInput {
  journal_voucher_id: string;
  allow_control_account_override: boolean;
  override_reason?: string;
}

export interface JournalVoucherSubmitOutput {
  journal_voucher_id: string;
  voucher_number: string;
  branch_id: string;
  docstatus: 1;
  posted_journal_entry_id: string;
  total_debit_piasters: number;
  total_credit_piasters: number;
  line_count: number;
}

export const accountingJournalVoucherSubmitAction = defineAction<
  JournalVoucherSubmitInput,
  JournalVoucherSubmitOutput
>({
  name: 'accounting.journalVoucher.submit',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description: 'Submit a Draft manual Journal Voucher (docstatus = 0 -> 1) and post balanced GL',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'journal_voucher',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.journalVoucher.submit');
    return {
      journal_voucher_id: requireString(obj, 'journal_voucher_id', 'accounting.journalVoucher.submit'),
      allow_control_account_override: optionalBoolean(obj, 'allow_control_account_override'),
      override_reason: optionalString(obj, 'override_reason'),
    };
  },
  getEntityId(input) {
    return input.journal_voucher_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const voucher = ctx.db
      .prepare('SELECT * FROM journal_vouchers WHERE id = ?')
      .get(input.journal_voucher_id) as unknown as JournalVoucherDbRow | undefined;
    if (!voucher) {
      throw new Error(`JOURNAL_VOUCHER_NOT_FOUND: '${input.journal_voucher_id}'`);
    }
    if (voucher.docstatus !== 0) {
      throw new Error(
        `JOURNAL_VOUCHER_NOT_DRAFT: voucher '${voucher.voucher_number}' has docstatus=${String(voucher.docstatus)}`,
      );
    }
    const res = submitJournalVoucherInternal(
      ctx,
      voucher,
      input.allow_control_account_override,
      input.override_reason,
      ctx.idempotencyKey,
    );
    return {
      journal_voucher_id: voucher.id,
      voucher_number: voucher.voucher_number,
      branch_id: voucher.branch_id,
      docstatus: 1,
      posted_journal_entry_id: res.journal_entry_id,
      total_debit_piasters: res.total_debit_piasters,
      total_credit_piasters: res.total_credit_piasters,
      line_count: res.line_count,
    };
  },
});

export interface JournalVoucherCancelInput {
  journal_voucher_id: string;
  cancel_reason: string;
  reversal_date?: string;
}

export interface JournalVoucherCancelOutput {
  journal_voucher_id: string;
  voucher_number: string;
  branch_id: string;
  docstatus: 2;
  posted_journal_entry_id: string;
  reversal_journal_entry_id: string;
  cancel_reason: string;
  cancelled_by: string;
  cancelled_at: string;
}

export const accountingJournalVoucherCancelAction = defineAction<
  JournalVoucherCancelInput,
  JournalVoucherCancelOutput
>({
  name: 'accounting.journalVoucher.cancel',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Cancel a submitted Journal Voucher (docstatus = 1 -> 2) by appending a balanced GL reversal entry',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'journal_voucher',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.journalVoucher.cancel');
    const revDate = optionalString(obj, 'reversal_date');
    return {
      journal_voucher_id: requireString(obj, 'journal_voucher_id', 'accounting.journalVoucher.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'accounting.journalVoucher.cancel'),
      reversal_date: revDate ? parseIsoYearMonth(revDate).datePart : undefined,
    };
  },
  getEntityId(input) {
    return input.journal_voucher_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'accounting.journalVoucher.cancel');

    const voucher = ctx.db
      .prepare('SELECT * FROM journal_vouchers WHERE id = ?')
      .get(input.journal_voucher_id) as unknown as JournalVoucherDbRow | undefined;
    if (!voucher) {
      throw new Error(`JOURNAL_VOUCHER_NOT_FOUND: '${input.journal_voucher_id}'`);
    }
    if (voucher.docstatus !== 1 || !voucher.posted_journal_entry_id) {
      throw new Error(
        `JOURNAL_VOUCHER_NOT_SUBMITTED: voucher '${voucher.voucher_number}' has docstatus=${String(voucher.docstatus)}`,
      );
    }

    const actorId = ctx.actorId ?? 'user_owner_default';
    const reversal = postReversalForJournalEntry(ctx.db, {
      originalJournalEntryId: voucher.posted_journal_entry_id,
      branchId: voucher.branch_id,
      reversalDate: input.reversal_date,
      referenceType: 'journal_voucher_reversal',
      referenceId: voucher.id,
      description: `Cancel ${voucher.voucher_number}: ${input.cancel_reason}`,
      idempotencyKey: ctx.dryRun
        ? `dry_jv_rev_${ctx.idempotencyKey}`
        : `jv_rev_${ctx.idempotencyKey}`,
      createdBy: actorId,
    });

    const cancelledAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE journal_vouchers
         SET docstatus = 2,
             reversal_journal_entry_id = ?,
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversal.journal_entry_id, input.cancel_reason, actorId, cancelledAt, voucher.id);

    return {
      journal_voucher_id: voucher.id,
      voucher_number: voucher.voucher_number,
      branch_id: voucher.branch_id,
      docstatus: 2,
      posted_journal_entry_id: voucher.posted_journal_entry_id,
      reversal_journal_entry_id: reversal.journal_entry_id,
      cancel_reason: input.cancel_reason,
      cancelled_by: actorId,
      cancelled_at: cancelledAt,
    };
  },
});

export interface JournalVoucherAmendInput {
  journal_voucher_id: string;
  entry_date?: string;
  description?: string;
  cost_center_id?: string;
  lines?: JournalLineInput[];
}

export interface JournalVoucherAmendOutput {
  journal_voucher_id: string;
  voucher_number: string;
  amended_from: string;
  branch_id: string;
  entry_date: string;
  description: string;
  cost_center_id: string | null;
  docstatus: 0;
  line_count: number;
}

export const accountingJournalVoucherAmendAction = defineAction<
  JournalVoucherAmendInput,
  JournalVoucherAmendOutput
>({
  name: 'accounting.journalVoucher.amend',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Amend a cancelled Journal Voucher (docstatus = 2) into a new Draft (docstatus = 0) with revision suffix',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'journal_voucher',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.journalVoucher.amend');
    const entryDateRaw = optionalString(obj, 'entry_date');
    const parsedLines =
      obj['lines'] !== undefined
        ? parseJournalLineInputs(obj['lines'], 'accounting.journalVoucher.amend').lines
        : undefined;
    return {
      journal_voucher_id: requireString(obj, 'journal_voucher_id', 'accounting.journalVoucher.amend'),
      entry_date: entryDateRaw ? parseIsoYearMonth(entryDateRaw).datePart : undefined,
      description: optionalString(obj, 'description'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
      lines: parsedLines,
    };
  },
  getEntityId(_input, output) {
    return output.journal_voucher_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'accounting.journalVoucher.amend');

    const orig = ctx.db
      .prepare('SELECT * FROM journal_vouchers WHERE id = ?')
      .get(input.journal_voucher_id) as unknown as JournalVoucherDbRow | undefined;
    if (!orig) {
      throw new Error(`JOURNAL_VOUCHER_NOT_FOUND: '${input.journal_voucher_id}'`);
    }
    if (orig.docstatus !== 2) {
      throw new Error(
        `JOURNAL_VOUCHER_NOT_CANCELLED: voucher '${orig.voucher_number}' has docstatus=${String(orig.docstatus)}; only cancelled (2) vouchers can be amended`,
      );
    }

    const nextLines =
      input.lines ?? (JSON.parse(orig.lines_json) as JournalLineInput[]);
    const nextEntryDate = input.entry_date ?? orig.entry_date;
    const nextDesc = input.description ?? orig.description;
    const nextCcRaw = input.cost_center_id ?? orig.cost_center_id;
    const nextCc = nextCcRaw ? validateLeafCostCenterOrThrow(ctx.db, nextCcRaw) : null;
    const newVoucherId = `jv_${crypto.randomUUID()}`;
    const newVoucherNumber = generateAmendedVoucherNumber(
      ctx.db,
      'journal_vouchers',
      orig.voucher_number,
    );
    const createdAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO journal_vouchers (
          id, voucher_number, branch_id, entry_date, description, cost_center_id, lines_json,
          docstatus, amended_from, posted_journal_entry_id, reversal_journal_entry_id,
          idempotency_key, created_by, created_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?, ?, NULL)`,
      )
      .run(
        newVoucherId,
        newVoucherNumber,
        orig.branch_id,
        nextEntryDate,
        nextDesc,
        nextCc,
        JSON.stringify(nextLines),
        orig.id,
        ctx.dryRun ? `dry_jv_amend_${ctx.idempotencyKey}` : `jv_amend_${ctx.idempotencyKey}`,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    return {
      journal_voucher_id: newVoucherId,
      voucher_number: newVoucherNumber,
      amended_from: orig.id,
      branch_id: orig.branch_id,
      entry_date: nextEntryDate,
      description: nextDesc,
      cost_center_id: nextCc,
      docstatus: 0,
      line_count: nextLines.length,
    };
  },
});

export interface JournalVoucherListInput {
  branch_id?: string;
  docstatus?: 0 | 1 | 2;
  limit: number;
}

export interface JournalVoucherListItem extends Omit<JournalVoucherDbRow, 'lines_json'> {
  lines: JournalLineInput[];
}

export interface JournalVoucherListOutput {
  journal_vouchers: JournalVoucherListItem[];
}

export const accountingJournalVoucherListAction = defineAction<
  JournalVoucherListInput,
  JournalVoucherListOutput
>({
  name: 'accounting.journalVoucher.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List manual Journal Vouchers filtered by optional branch_id and docstatus',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'journal_voucher',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.journalVoucher.list');
    const docstatus = optionalInt(obj, 'docstatus');
    if (docstatus !== undefined && docstatus !== 0 && docstatus !== 1 && docstatus !== 2) {
      throw new Error('accounting.journalVoucher.list.docstatus must be 0, 1, or 2');
    }
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      docstatus,
      limit: Math.max(1, Math.min(500, optionalInt(obj, 'limit') ?? 100)),
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.docstatus !== undefined) {
      clauses.push('docstatus = ?');
      params.push(input.docstatus);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT * FROM journal_vouchers
         ${whereSql}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params, input.limit) as unknown as JournalVoucherDbRow[];

    return {
      journal_vouchers: rows.map(({ lines_json, ...rest }) => ({
        ...rest,
        lines: JSON.parse(lines_json) as JournalLineInput[],
      })),
    };
  },
});

// ============================================================
// 5. AR/AP PAYMENT ENTRIES & ALLOCATIONS + PARTY STATEMENT
// ============================================================
export interface PaymentEntryReferenceInput {
  reference_type: 'purchase_invoice' | 'sales_order';
  reference_id: string;
  allocated_piasters: number;
}

export interface SupplierBillAllocationInput {
  supplier_bill_id: string;
  allocated_piasters: number;
}

export interface PaymentEntryCreateInput {
  branch_id: string;
  payment_type: 'receive' | 'pay';
  party_type: 'customer' | 'supplier';
  party_id: string;
  payment_account_role: ExpensePaymentAccountRole;
  paid_account_id?: string;
  paid_amount_piasters: number;
  posting_date?: string;
  cost_center_id?: string;
  notes?: string;
  save_as_draft: boolean;
  references: PaymentEntryReferenceInput[];
  bill_allocations?: SupplierBillAllocationInput[];
}

export interface PaymentEntryRecordOutput {
  payment_entry_id: string;
  voucher_number: string;
  branch_id: string;
  payment_type: 'receive' | 'pay';
  party_type: 'customer' | 'supplier';
  party_id: string;
  payment_account_role: ExpensePaymentAccountRole;
  paid_account_id?: string | null;
  cost_center_id: string | null;
  posting_date: string;
  paid_amount_piasters: number;
  allocated_amount_piasters: number;
  unallocated_amount_piasters: number;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  references: PaymentEntryReferenceInput[];
  bill_allocations?: SupplierBillAllocationInput[];
}

interface PaymentEntryDbRow {
  id: string;
  voucher_number: string;
  branch_id: string;
  payment_type: 'receive' | 'pay';
  party_type: 'customer' | 'supplier';
  party_id: string;
  payment_account_role: ExpensePaymentAccountRole;
  paid_account_id?: string | null;
  cost_center_id: string | null;
  posting_date: string;
  paid_amount_piasters: number;
  allocated_amount_piasters: number;
  unallocated_amount_piasters: number;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  notes: string | null;
  cancel_reason: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  created_by: string;
  created_at: string;
  submitted_at: string | null;
}

function parseBillAllocations(
  raw: unknown,
  partyType: 'customer' | 'supplier',
  actionName: string,
): SupplierBillAllocationInput[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  const arr = parseArrayInput(raw, 'bill_allocations', actionName);
  if (arr.length > 0 && partyType !== 'supplier') {
    throw new Error('BILL_ALLOCATION_SUPPLIER_ONLY: bill_allocations only applies to supplier payments');
  }
  const seen = new Set<string>();
  return arr.map((item, idx) => {
    const rec = asRecord(item, `${actionName}.bill_allocations[${idx}]`);
    const billId = requireString(rec, 'supplier_bill_id', `${actionName}.bill_allocations[${idx}]`);
    if (seen.has(billId)) {
      throw new Error(`DUPLICATE_BILL_ALLOCATION: '${billId}'`);
    }
    seen.add(billId);
    const alloc = requireInt(rec, 'allocated_piasters', `${actionName}.bill_allocations[${idx}]`);
    if (alloc <= 0) {
      throw new Error(`${actionName}.bill_allocations[${idx}].allocated_piasters must be > 0`);
    }
    return {
      supplier_bill_id: billId,
      allocated_piasters: alloc,
    };
  });
}

function parsePaymentReferences(
  raw: unknown,
  partyType: 'customer' | 'supplier',
  paidAmountPiasters: number,
  actionName: string,
): { references: PaymentEntryReferenceInput[]; allocatedAmount: number; unallocatedAmount: number } {
  if (raw === undefined || raw === null) {
    return { references: [], allocatedAmount: 0, unallocatedAmount: paidAmountPiasters };
  }
  const arr = parseArrayInput(raw, 'references', actionName);
  const expectedRefType = partyType === 'supplier' ? 'purchase_invoice' : 'sales_order';
  const seen = new Set<string>();
  let allocatedAmount = 0;

  const references: PaymentEntryReferenceInput[] = arr.map((item, idx) => {
    const rec = asRecord(item, `${actionName}.references[${idx}]`);
    const refType = requireString(rec, 'reference_type', `${actionName}.references[${idx}]`);
    if (refType !== 'purchase_invoice' && refType !== 'sales_order') {
      throw new Error(`INVALID_REFERENCE_TYPE: '${refType}'`);
    }
    if (refType !== expectedRefType) {
      throw new Error(
        `REFERENCE_PARTY_MISMATCH: party_type '${partyType}' requires reference_type '${expectedRefType}', got '${refType}'`,
      );
    }
    const refId = requireString(rec, 'reference_id', `${actionName}.references[${idx}]`);
    const dedupKey = `${refType}:${refId}`;
    if (seen.has(dedupKey)) {
      throw new Error(`DUPLICATE_PAYMENT_REFERENCE: '${dedupKey}'`);
    }
    seen.add(dedupKey);
    const alloc = requireInt(rec, 'allocated_piasters', `${actionName}.references[${idx}]`);
    if (alloc <= 0) {
      throw new Error(`${actionName}.references[${idx}].allocated_piasters must be > 0`);
    }
    allocatedAmount += alloc;
    return {
      reference_type: refType,
      reference_id: refId,
      allocated_piasters: alloc,
    };
  });

  if (allocatedAmount > paidAmountPiasters) {
    throw new Error(
      `ALLOCATION_EXCEEDS_PAYMENT: sum(allocated_piasters)=${allocatedAmount} > paid_amount_piasters=${paidAmountPiasters}`,
    );
  }

  return {
    references,
    allocatedAmount,
    unallocatedAmount: paidAmountPiasters - allocatedAmount,
  };
}

function assertPartyExistsAndMatchesPaymentType(
  db: DatabaseSync,
  paymentType: 'receive' | 'pay',
  partyType: 'customer' | 'supplier',
  partyId: string,
): void {
  if (partyType === 'supplier' && paymentType !== 'pay') {
    throw new Error("PAYMENT_PARTY_MISMATCH: supplier payments must have payment_type='pay'");
  }
  if (partyType === 'customer' && paymentType !== 'receive') {
    throw new Error("PAYMENT_PARTY_MISMATCH: customer receipts must have payment_type='receive'");
  }
  if (partyType === 'supplier') {
    const sup = db
      .prepare('SELECT id, is_active FROM suppliers WHERE id = ?')
      .get(partyId) as { id: string; is_active: number } | undefined;
    if (!sup || sup.is_active !== 1) {
      throw new Error(`SUPPLIER_NOT_FOUND_OR_INACTIVE: '${partyId}'`);
    }
  } else {
    const cust = db
      .prepare('SELECT id FROM customers WHERE id = ?')
      .get(partyId) as { id: string } | undefined;
    if (!cust) {
      throw new Error(`CUSTOMER_NOT_FOUND: '${partyId}'`);
    }
  }
}

function submitPaymentEntryInternal(
  ctx: ActionTransactionContext,
  pe: PaymentEntryDbRow,
  references: readonly PaymentEntryReferenceInput[],
  billAllocations: readonly SupplierBillAllocationInput[],
  idempotencySuffix: string,
): { journal_entry_id: string } {
  assertPartyExistsAndMatchesPaymentType(ctx.db, pe.payment_type, pe.party_type, pe.party_id);
  const nowIso = new Date().toISOString();

  for (const ref of references) {
    if (ref.reference_type === 'purchase_invoice') {
      const inv = ctx.db
        .prepare(
          `SELECT id, branch_id, supplier_id, total_piasters, paid_amount_piasters, status, docstatus
           FROM purchase_invoices
           WHERE id = ?`,
        )
        .get(ref.reference_id) as
        | {
            id: string;
            branch_id: string;
            supplier_id: string;
            total_piasters: number;
            paid_amount_piasters: number;
            status: string;
            docstatus: number;
          }
        | undefined;
      if (!inv) {
        throw new Error(`PURCHASE_INVOICE_NOT_FOUND: '${ref.reference_id}'`);
      }
      if (inv.branch_id !== pe.branch_id) {
        throw new Error(
          `CROSS_BRANCH: purchase invoice '${inv.id}' belongs to '${inv.branch_id}', not '${pe.branch_id}'`,
        );
      }
      if (inv.supplier_id !== pe.party_id) {
        throw new Error(
          `INVOICE_PARTY_MISMATCH: purchase invoice '${inv.id}' belongs to supplier '${inv.supplier_id}', not '${pe.party_id}'`,
        );
      }
      if (inv.docstatus !== 1 || inv.status === 'reversed') {
        throw new Error(
          `INVOICE_NOT_SUBMITTED: purchase invoice '${inv.id}' has docstatus=${String(inv.docstatus)}, status='${inv.status}'`,
        );
      }
      const remaining = Number(inv.total_piasters) - Number(inv.paid_amount_piasters);
      if (ref.allocated_piasters > remaining) {
        throw new Error(
          `ALLOCATION_EXCEEDS_OUTSTANDING: allocated ${ref.allocated_piasters} exceeds remaining ${remaining} on purchase invoice '${inv.id}'`,
        );
      }
      const newPaid = Number(inv.paid_amount_piasters) + ref.allocated_piasters;
      const newStatus = newPaid === Number(inv.total_piasters) ? 'paid' : 'partially_paid';
      ctx.db
        .prepare('UPDATE purchase_invoices SET paid_amount_piasters = ?, status = ? WHERE id = ?')
        .run(newPaid, newStatus, inv.id);
    } else {
      const ord = ctx.db
        .prepare(
          `SELECT id, branch_id, customer_id, total_piasters, rounding_piasters,
                  paid_piasters, amount_due_piasters, status
           FROM orders
           WHERE id = ?`,
        )
        .get(ref.reference_id) as
        | {
            id: string;
            branch_id: string;
            customer_id: string | null;
            total_piasters: number;
            rounding_piasters: number;
            paid_piasters: number;
            amount_due_piasters: number;
            status: string;
          }
        | undefined;
      if (!ord) {
        throw new Error(`SALES_ORDER_NOT_FOUND: '${ref.reference_id}'`);
      }
      if (ord.branch_id !== pe.branch_id) {
        throw new Error(
          `CROSS_BRANCH: sales order '${ord.id}' belongs to '${ord.branch_id}', not '${pe.branch_id}'`,
        );
      }
      if (ord.customer_id !== pe.party_id) {
        throw new Error(
          `ORDER_PARTY_MISMATCH: order '${ord.id}' belongs to customer '${ord.customer_id ?? 'none'}', not '${pe.party_id}'`,
        );
      }
      if (
        ord.status === 'split_parent' ||
        ord.status === 'merged' ||
        ord.status === 'refunded' ||
        ord.status.startsWith('voided') ||
        ord.status === 'open'
      ) {
        throw new Error(
          `ORDER_NOT_ALLOCATABLE: order '${ord.id}' has status '${ord.status}'`,
        );
      }
      const remaining = Number(ord.amount_due_piasters);
      if (remaining <= 0 || ref.allocated_piasters > remaining) {
        throw new Error(
          `ALLOCATION_EXCEEDS_OUTSTANDING: allocated ${ref.allocated_piasters} exceeds remaining ${remaining} on sales order '${ord.id}'`,
        );
      }
      const newPaid = Number(ord.paid_piasters) + ref.allocated_piasters;
      const newDue = remaining - ref.allocated_piasters;
      const newStatus = newDue === 0 ? 'completed' : 'partially_paid';
      ctx.db
        .prepare(
          `UPDATE orders
           SET paid_piasters = ?,
               amount_due_piasters = ?,
               status = ?,
               completed_at = CASE WHEN ? = 0 THEN COALESCE(completed_at, ?) ELSE completed_at END
           WHERE id = ?`,
        )
        .run(newPaid, newDue, newStatus, newDue, nowIso, ord.id);
    }
  }

  if (billAllocations.length > 0 && isV27SchemaApplied(ctx.db)) {
    for (const balloc of billAllocations) {
      const bill = ctx.db
        .prepare(
          `SELECT id, branch_id, supplier_id, total_piasters, paid_amount_piasters, status, docstatus
           FROM supplier_bills
           WHERE id = ?`,
        )
        .get(balloc.supplier_bill_id) as
        | {
            id: string;
            branch_id: string;
            supplier_id: string;
            total_piasters: number;
            paid_amount_piasters: number;
            status: string;
            docstatus: number;
          }
        | undefined;
      if (!bill) {
        throw new Error(`SUPPLIER_BILL_NOT_FOUND: '${balloc.supplier_bill_id}'`);
      }
      if (bill.branch_id !== pe.branch_id) {
        throw new Error(
          `CROSS_BRANCH: supplier bill '${bill.id}' belongs to '${bill.branch_id}', not '${pe.branch_id}'`,
        );
      }
      if (bill.supplier_id !== pe.party_id) {
        throw new Error(
          `BILL_PARTY_MISMATCH: supplier bill '${bill.id}' belongs to supplier '${bill.supplier_id}', not '${pe.party_id}'`,
        );
      }
      if (bill.docstatus !== 1 || bill.status === 'cancelled') {
        throw new Error(
          `BILL_NOT_SUBMITTED: supplier bill '${bill.id}' has docstatus=${String(bill.docstatus)}, status='${bill.status}'`,
        );
      }
      const remaining = Number(bill.total_piasters) - Number(bill.paid_amount_piasters);
      if (balloc.allocated_piasters > remaining) {
        throw new Error(
          `ALLOCATION_EXCEEDS_OUTSTANDING: allocated ${balloc.allocated_piasters} exceeds remaining ${remaining} on supplier bill '${bill.id}'`,
        );
      }
      const newPaid = Number(bill.paid_amount_piasters) + balloc.allocated_piasters;
      const newStatus = newPaid === Number(bill.total_piasters) ? 'paid' : 'partially_paid';
      ctx.db
        .prepare('UPDATE supplier_bills SET paid_amount_piasters = ?, status = ? WHERE id = ?')
        .run(newPaid, newStatus, bill.id);
    }
  }

  const resolvedCashAccount = pe.paid_account_id
    ? resolveSelectableCashOrCustodyAccount(ctx.db, pe.paid_account_id)
    : null;

  const glLines: JournalLineInput[] =
    pe.payment_type === 'pay'
      ? [
          {
            system_role: 'supplier_payable',
            cost_center_id: pe.cost_center_id,
            subledger_entity_type: 'supplier',
            subledger_entity_id: pe.party_id,
            debit_piasters: pe.paid_amount_piasters,
            credit_piasters: 0,
            memo: `Supplier payment ${pe.voucher_number}`,
          },
          resolvedCashAccount
            ? {
                account_id: resolvedCashAccount.id,
                cost_center_id: pe.cost_center_id,
                debit_piasters: 0,
                credit_piasters: pe.paid_amount_piasters,
                memo: `Paid via ${resolvedCashAccount.name} (${pe.voucher_number})`,
              }
            : {
                system_role: pe.payment_account_role,
                cost_center_id: pe.cost_center_id,
                debit_piasters: 0,
                credit_piasters: pe.paid_amount_piasters,
                memo: `Paid via ${pe.payment_account_role} (${pe.voucher_number})`,
              },
        ]
      : [
          resolvedCashAccount
            ? {
                account_id: resolvedCashAccount.id,
                cost_center_id: pe.cost_center_id,
                debit_piasters: pe.paid_amount_piasters,
                credit_piasters: 0,
                memo: `Received via ${resolvedCashAccount.name} (${pe.voucher_number})`,
              }
            : {
                system_role: pe.payment_account_role,
                cost_center_id: pe.cost_center_id,
                debit_piasters: pe.paid_amount_piasters,
                credit_piasters: 0,
                memo: `Received via ${pe.payment_account_role} (${pe.voucher_number})`,
              },
          {
            system_role: 'customer_receivable',
            cost_center_id: pe.cost_center_id,
            subledger_entity_type: 'customer',
            subledger_entity_id: pe.party_id,
            debit_piasters: 0,
            credit_piasters: pe.paid_amount_piasters,
            memo: `Customer receipt ${pe.voucher_number}`,
          },
        ];

  const posted = postBalancedJournalEntry(ctx.db, {
    branchId: pe.branch_id,
    entryDate: pe.posting_date,
    description: `Payment Entry ${pe.voucher_number} (${pe.payment_type} ${pe.party_type} ${pe.party_id})${pe.notes ? `: ${pe.notes}` : ''}`,
    referenceType: 'payment_entry',
    referenceId: pe.id,
    idempotencyKey: ctx.dryRun ? `dry_pe_je_${idempotencySuffix}` : `pe_je_${idempotencySuffix}`,
    createdBy: ctx.actorId ?? 'user_owner_default',
    lines: glLines,
  });

  ctx.db
    .prepare(
      `UPDATE payment_entries
       SET docstatus = 1,
           journal_entry_id = ?,
           submitted_at = ?
       WHERE id = ?`,
    )
    .run(posted.journal_entry_id, nowIso, pe.id);

  return { journal_entry_id: posted.journal_entry_id };
}

export const accountingPaymentEntryCreateAction = defineAction<
  PaymentEntryCreateInput,
  PaymentEntryRecordOutput
>({
  name: 'accounting.paymentEntry.create',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Create an AR/AP Payment Entry with multi-invoice allocations and optional unallocated advance (instant submit by default)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'payment_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.paymentEntry.create');
    const paymentType = requireString(obj, 'payment_type', 'accounting.paymentEntry.create');
    if (paymentType !== 'receive' && paymentType !== 'pay') {
      throw new Error(`Invalid payment_type: '${paymentType}'`);
    }
    const partyType = requireString(obj, 'party_type', 'accounting.paymentEntry.create');
    if (partyType !== 'customer' && partyType !== 'supplier') {
      throw new Error(`Invalid party_type: '${partyType}'`);
    }
    const paidAccountId = optionalString(obj, 'paid_account_id');
    const roleRaw =
      optionalString(obj, 'payment_account_role') ??
      optionalString(obj, 'paid_from_account_role') ??
      optionalString(obj, 'paid_to_account_role');
    if (!paidAccountId && (!roleRaw || !VALID_PAYMENT_ACCOUNT_ROLES.has(roleRaw as ExpensePaymentAccountRole))) {
      throw new Error(`Invalid payment_account_role: '${roleRaw ?? ''}'`);
    }
    if (roleRaw && !VALID_PAYMENT_ACCOUNT_ROLES.has(roleRaw as ExpensePaymentAccountRole)) {
      throw new Error(`Invalid payment_account_role: '${roleRaw}'`);
    }
    const paidAmount = requireInt(obj, 'paid_amount_piasters', 'accounting.paymentEntry.create');
    if (paidAmount <= 0) {
      throw new Error('accounting.paymentEntry.create.paid_amount_piasters must be > 0');
    }
    const postingDateRaw = optionalString(obj, 'posting_date');
    const { references } = parsePaymentReferences(
      obj['references'],
      partyType,
      paidAmount,
      'accounting.paymentEntry.create',
    );
    const billAllocations = parseBillAllocations(
      obj['bill_allocations'],
      partyType,
      'accounting.paymentEntry.create',
    );
    const totalAllocated =
      references.reduce((s, r) => s + r.allocated_piasters, 0) +
      billAllocations.reduce((s, b) => s + b.allocated_piasters, 0);
    if (totalAllocated > paidAmount) {
      throw new Error(
        `ALLOCATION_EXCEEDS_PAYMENT: sum(allocated_piasters)=${totalAllocated} > paid_amount_piasters=${paidAmount}`,
      );
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.paymentEntry.create'),
      payment_type: paymentType,
      party_type: partyType,
      party_id: requireString(obj, 'party_id', 'accounting.paymentEntry.create'),
      payment_account_role: (roleRaw as ExpensePaymentAccountRole | undefined) ?? 'main_safe',
      paid_account_id: paidAccountId,
      paid_amount_piasters: paidAmount,
      posting_date: postingDateRaw ? parseIsoYearMonth(postingDateRaw).datePart : undefined,
      cost_center_id: optionalString(obj, 'cost_center_id'),
      notes: optionalString(obj, 'notes'),
      save_as_draft: optionalBoolean(obj, 'save_as_draft'),
      references,
      bill_allocations: billAllocations,
    };
  },
  getEntityId(_input, output) {
    return output.payment_entry_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.payment.entry', 'accounting.paymentEntry.create');
    verifyAccountingChartIntegrity(ctx.db);

    assertPartyExistsAndMatchesPaymentType(
      ctx.db,
      input.payment_type,
      input.party_type,
      input.party_id,
    );

    const v27Active = isV27SchemaApplied(ctx.db);
    const customAccount = input.paid_account_id
      ? resolveSelectableCashOrCustodyAccount(ctx.db, input.paid_account_id)
      : null;
    const effectiveRole: ExpensePaymentAccountRole =
      customAccount?.system_role &&
      VALID_PAYMENT_ACCOUNT_ROLES.has(customAccount.system_role as ExpensePaymentAccountRole)
        ? (customAccount.system_role as ExpensePaymentAccountRole)
        : input.payment_account_role;

    const resolvedCc = input.cost_center_id
      ? validateLeafCostCenterOrThrow(ctx.db, input.cost_center_id)
      : resolveDefaultCostCenterId(ctx.db, input.branch_id);

    const postingDate = input.posting_date ?? todayIsoDate();
    const peId = `pe_${crypto.randomUUID()}`;
    const voucherNumber = generateSequentialVoucherNumber(
      ctx.db,
      'payment_entries',
      'PE',
      postingDate,
    );
    const billAllocs = input.bill_allocations ?? [];
    const allocatedAmount =
      input.references.reduce((s, r) => s + r.allocated_piasters, 0) +
      billAllocs.reduce((s, b) => s + b.allocated_piasters, 0);
    const unallocatedAmount = input.paid_amount_piasters - allocatedAmount;
    const createdAt = new Date().toISOString();
    const actorId = ctx.actorId ?? 'user_owner_default';

    if (v27Active) {
      ctx.db
        .prepare(
          `INSERT INTO payment_entries (
            id, voucher_number, branch_id, payment_type, party_type, party_id,
            payment_account_role, paid_account_id, cost_center_id, posting_date,
            paid_amount_piasters, allocated_amount_piasters, unallocated_amount_piasters,
            docstatus, amended_from, journal_entry_id, reversal_journal_entry_id,
            notes, idempotency_key, created_by, created_at, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
        )
        .run(
          peId,
          voucherNumber,
          input.branch_id,
          input.payment_type,
          input.party_type,
          input.party_id,
          effectiveRole,
          customAccount?.id ?? null,
          resolvedCc,
          postingDate,
          input.paid_amount_piasters,
          allocatedAmount,
          unallocatedAmount,
          input.notes ?? null,
          ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
          actorId,
          createdAt,
        );
    } else {
      ctx.db
        .prepare(
          `INSERT INTO payment_entries (
            id, voucher_number, branch_id, payment_type, party_type, party_id,
            payment_account_role, cost_center_id, posting_date,
            paid_amount_piasters, allocated_amount_piasters, unallocated_amount_piasters,
            docstatus, amended_from, journal_entry_id, reversal_journal_entry_id,
            notes, idempotency_key, created_by, created_at, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
        )
        .run(
          peId,
          voucherNumber,
          input.branch_id,
          input.payment_type,
          input.party_type,
          input.party_id,
          effectiveRole,
          resolvedCc,
          postingDate,
          input.paid_amount_piasters,
          allocatedAmount,
          unallocatedAmount,
          input.notes ?? null,
          ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
          actorId,
          createdAt,
        );
    }

    const insertRef = ctx.db.prepare(
      `INSERT INTO payment_entry_references (
        id, payment_entry_id, reference_type, reference_id, allocated_piasters, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const ref of input.references) {
      insertRef.run(
        `per_${crypto.randomUUID()}`,
        peId,
        ref.reference_type,
        ref.reference_id,
        ref.allocated_piasters,
        createdAt,
      );
    }

    if (billAllocs.length > 0 && v27Active) {
      const insertBillAlloc = ctx.db.prepare(
        `INSERT INTO supplier_bill_payment_allocations (
          id, payment_entry_id, supplier_bill_id, allocated_piasters, created_at
        ) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const balloc of billAllocs) {
        insertBillAlloc.run(
          `sbpa_${crypto.randomUUID()}`,
          peId,
          balloc.supplier_bill_id,
          balloc.allocated_piasters,
          createdAt,
        );
      }
    }

    if (input.save_as_draft) {
      return {
        payment_entry_id: peId,
        voucher_number: voucherNumber,
        branch_id: input.branch_id,
        payment_type: input.payment_type,
        party_type: input.party_type,
        party_id: input.party_id,
        payment_account_role: effectiveRole,
        paid_account_id: customAccount?.id ?? null,
        cost_center_id: resolvedCc,
        posting_date: postingDate,
        paid_amount_piasters: input.paid_amount_piasters,
        allocated_amount_piasters: allocatedAmount,
        unallocated_amount_piasters: unallocatedAmount,
        docstatus: 0,
        amended_from: null,
        journal_entry_id: null,
        reversal_journal_entry_id: null,
        references: input.references,
        bill_allocations: billAllocs,
      };
    }

    const peRow = ctx.db
      .prepare('SELECT * FROM payment_entries WHERE id = ?')
      .get(peId) as unknown as PaymentEntryDbRow;
    const submitted = submitPaymentEntryInternal(
      ctx,
      peRow,
      input.references,
      billAllocs,
      ctx.idempotencyKey,
    );

    return {
      payment_entry_id: peId,
      voucher_number: voucherNumber,
      branch_id: input.branch_id,
      payment_type: input.payment_type,
      party_type: input.party_type,
      party_id: input.party_id,
      payment_account_role: effectiveRole,
      paid_account_id: customAccount?.id ?? null,
      cost_center_id: resolvedCc,
      posting_date: postingDate,
      paid_amount_piasters: input.paid_amount_piasters,
      allocated_amount_piasters: allocatedAmount,
      unallocated_amount_piasters: unallocatedAmount,
      docstatus: 1,
      amended_from: null,
      journal_entry_id: submitted.journal_entry_id,
      reversal_journal_entry_id: null,
      references: input.references,
      bill_allocations: billAllocs,
    };
  },
});

export interface PaymentEntrySubmitInput {
  payment_entry_id: string;
}

export const accountingPaymentEntrySubmitAction = defineAction<
  PaymentEntrySubmitInput,
  PaymentEntryRecordOutput
>({
  name: 'accounting.paymentEntry.submit',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Submit a Draft Payment Entry (docstatus = 0 -> 1), updating allocated invoices and posting balanced GL',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'payment_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.paymentEntry.submit');
    return {
      payment_entry_id: requireString(obj, 'payment_entry_id', 'accounting.paymentEntry.submit'),
    };
  },
  getEntityId(input) {
    return input.payment_entry_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.payment.entry', 'accounting.paymentEntry.submit');

    const pe = ctx.db
      .prepare('SELECT * FROM payment_entries WHERE id = ?')
      .get(input.payment_entry_id) as unknown as PaymentEntryDbRow | undefined;
    if (!pe) {
      throw new Error(`PAYMENT_ENTRY_NOT_FOUND: '${input.payment_entry_id}'`);
    }
    if (pe.docstatus !== 0) {
      throw new Error(
        `PAYMENT_ENTRY_NOT_DRAFT: '${pe.voucher_number}' has docstatus=${String(pe.docstatus)}`,
      );
    }

    const refs = ctx.db
      .prepare(
        `SELECT reference_type, reference_id, allocated_piasters
         FROM payment_entry_references
         WHERE payment_entry_id = ?
         ORDER BY rowid ASC`,
      )
      .all(pe.id) as unknown as PaymentEntryReferenceInput[];

    const billAllocs = isV27SchemaApplied(ctx.db)
      ? (ctx.db
          .prepare(
            `SELECT supplier_bill_id, allocated_piasters
             FROM supplier_bill_payment_allocations
             WHERE payment_entry_id = ?
             ORDER BY rowid ASC`,
          )
          .all(pe.id) as unknown as SupplierBillAllocationInput[])
      : [];

    const submitted = submitPaymentEntryInternal(ctx, pe, refs, billAllocs, ctx.idempotencyKey);

    return {
      payment_entry_id: pe.id,
      voucher_number: pe.voucher_number,
      branch_id: pe.branch_id,
      payment_type: pe.payment_type,
      party_type: pe.party_type,
      party_id: pe.party_id,
      payment_account_role: pe.payment_account_role,
      paid_account_id: pe.paid_account_id ?? null,
      cost_center_id: pe.cost_center_id,
      posting_date: pe.posting_date,
      paid_amount_piasters: pe.paid_amount_piasters,
      allocated_amount_piasters: pe.allocated_amount_piasters,
      unallocated_amount_piasters: pe.unallocated_amount_piasters,
      docstatus: 1,
      amended_from: pe.amended_from,
      journal_entry_id: submitted.journal_entry_id,
      reversal_journal_entry_id: null,
      references: refs,
      bill_allocations: billAllocs,
    };
  },
});

export interface PaymentEntryCancelInput {
  payment_entry_id: string;
  cancel_reason: string;
  reversal_date?: string;
}

export interface PaymentEntryCancelOutput {
  payment_entry_id: string;
  voucher_number: string;
  branch_id: string;
  docstatus: 2;
  journal_entry_id: string;
  reversal_journal_entry_id: string;
  restored_reference_count: number;
  cancel_reason: string;
  cancelled_by: string;
  cancelled_at: string;
}

export const accountingPaymentEntryCancelAction = defineAction<
  PaymentEntryCancelInput,
  PaymentEntryCancelOutput
>({
  name: 'accounting.paymentEntry.cancel',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Cancel a submitted Payment Entry (docstatus = 1 -> 2), posting reversal GL and restoring invoice/order balances',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'payment_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.paymentEntry.cancel');
    const revDate = optionalString(obj, 'reversal_date');
    return {
      payment_entry_id: requireString(obj, 'payment_entry_id', 'accounting.paymentEntry.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'accounting.paymentEntry.cancel'),
      reversal_date: revDate ? parseIsoYearMonth(revDate).datePart : undefined,
    };
  },
  getEntityId(input) {
    return input.payment_entry_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'accounting.paymentEntry.cancel');

    const pe = ctx.db
      .prepare('SELECT * FROM payment_entries WHERE id = ?')
      .get(input.payment_entry_id) as unknown as PaymentEntryDbRow | undefined;
    if (!pe) {
      throw new Error(`PAYMENT_ENTRY_NOT_FOUND: '${input.payment_entry_id}'`);
    }
    if (pe.docstatus !== 1 || !pe.journal_entry_id) {
      throw new Error(
        `PAYMENT_ENTRY_NOT_SUBMITTED: '${pe.voucher_number}' has docstatus=${String(pe.docstatus)}`,
      );
    }

    const actorId = ctx.actorId ?? 'user_owner_default';
    const reversal = postReversalForJournalEntry(ctx.db, {
      originalJournalEntryId: pe.journal_entry_id,
      branchId: pe.branch_id,
      reversalDate: input.reversal_date,
      referenceType: 'payment_entry_reversal',
      referenceId: pe.id,
      description: `Cancel Payment Entry ${pe.voucher_number}: ${input.cancel_reason}`,
      idempotencyKey: ctx.dryRun
        ? `dry_pe_rev_${ctx.idempotencyKey}`
        : `pe_rev_${ctx.idempotencyKey}`,
      createdBy: actorId,
    });

    const refs = ctx.db
      .prepare(
        `SELECT reference_type, reference_id, allocated_piasters
         FROM payment_entry_references
         WHERE payment_entry_id = ?
         ORDER BY rowid ASC`,
      )
      .all(pe.id) as unknown as PaymentEntryReferenceInput[];

    for (const ref of refs) {
      if (ref.reference_type === 'purchase_invoice') {
        const inv = ctx.db
          .prepare('SELECT id, total_piasters, paid_amount_piasters, status FROM purchase_invoices WHERE id = ?')
          .get(ref.reference_id) as
          | { id: string; total_piasters: number; paid_amount_piasters: number; status: string }
          | undefined;
        if (inv && inv.status !== 'reversed') {
          const newPaid = Math.max(0, Number(inv.paid_amount_piasters) - Number(ref.allocated_piasters));
          const newStatus =
            newPaid === 0 ? 'posted' : newPaid >= Number(inv.total_piasters) ? 'paid' : 'partially_paid';
          ctx.db
            .prepare('UPDATE purchase_invoices SET paid_amount_piasters = ?, status = ? WHERE id = ?')
            .run(newPaid, newStatus, inv.id);
        }
      } else {
        const ord = ctx.db
          .prepare('SELECT id, paid_piasters, amount_due_piasters, status FROM orders WHERE id = ?')
          .get(ref.reference_id) as
          | { id: string; paid_piasters: number; amount_due_piasters: number; status: string }
          | undefined;
        if (ord) {
          const newPaid = Math.max(0, Number(ord.paid_piasters) - Number(ref.allocated_piasters));
          const newDue = Number(ord.amount_due_piasters) + Number(ref.allocated_piasters);
          ctx.db
            .prepare(
              `UPDATE orders
               SET paid_piasters = ?,
                   amount_due_piasters = ?,
                   status = 'partially_paid'
               WHERE id = ?`,
            )
            .run(newPaid, newDue, ord.id);
        }
      }
    }

    const billAllocs = isV27SchemaApplied(ctx.db)
      ? (ctx.db
          .prepare(
            `SELECT supplier_bill_id, allocated_piasters
             FROM supplier_bill_payment_allocations
             WHERE payment_entry_id = ?
             ORDER BY rowid ASC`,
          )
          .all(pe.id) as unknown as SupplierBillAllocationInput[])
      : [];

    for (const balloc of billAllocs) {
      const bill = ctx.db
        .prepare('SELECT id, total_piasters, paid_amount_piasters, status FROM supplier_bills WHERE id = ?')
        .get(balloc.supplier_bill_id) as
        | { id: string; total_piasters: number; paid_amount_piasters: number; status: string }
        | undefined;
      if (bill && bill.status !== 'cancelled') {
        const newPaid = Math.max(0, Number(bill.paid_amount_piasters) - Number(balloc.allocated_piasters));
        const newStatus =
          newPaid === 0 ? 'posted' : newPaid >= Number(bill.total_piasters) ? 'paid' : 'partially_paid';
        ctx.db
          .prepare('UPDATE supplier_bills SET paid_amount_piasters = ?, status = ? WHERE id = ?')
          .run(newPaid, newStatus, bill.id);
      }
    }

    const cancelledAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE payment_entries
         SET docstatus = 2,
             reversal_journal_entry_id = ?,
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversal.journal_entry_id, input.cancel_reason, actorId, cancelledAt, pe.id);

    return {
      payment_entry_id: pe.id,
      voucher_number: pe.voucher_number,
      branch_id: pe.branch_id,
      docstatus: 2,
      journal_entry_id: pe.journal_entry_id,
      reversal_journal_entry_id: reversal.journal_entry_id,
      restored_reference_count: refs.length + billAllocs.length,
      cancel_reason: input.cancel_reason,
      cancelled_by: actorId,
      cancelled_at: cancelledAt,
    };
  },
});

export interface PaymentEntryAmendInput {
  payment_entry_id: string;
  payment_account_role?: ExpensePaymentAccountRole;
  paid_account_id?: string;
  paid_amount_piasters?: number;
  posting_date?: string;
  cost_center_id?: string;
  notes?: string;
  references?: PaymentEntryReferenceInput[];
  bill_allocations?: SupplierBillAllocationInput[];
}

export const accountingPaymentEntryAmendAction = defineAction<
  PaymentEntryAmendInput,
  PaymentEntryRecordOutput
>({
  name: 'accounting.paymentEntry.amend',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Amend a cancelled Payment Entry (docstatus = 2) into a new Draft (docstatus = 0) copying header and references',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'payment_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.paymentEntry.amend');
    const roleRaw = optionalString(obj, 'payment_account_role');
    if (roleRaw && !VALID_PAYMENT_ACCOUNT_ROLES.has(roleRaw as ExpensePaymentAccountRole)) {
      throw new Error(`Invalid payment_account_role: '${roleRaw}'`);
    }
    const paidAmt = optionalInt(obj, 'paid_amount_piasters');
    if (paidAmt !== undefined && paidAmt <= 0) {
      throw new Error('accounting.paymentEntry.amend.paid_amount_piasters must be > 0');
    }
    const postDateRaw = optionalString(obj, 'posting_date');
    let parsedRefs: PaymentEntryReferenceInput[] | undefined;
    if (obj['references'] !== undefined) {
      const arr = parseArrayInput(obj['references'], 'references', 'accounting.paymentEntry.amend');
      parsedRefs = arr.map((item, idx) => {
        const rec = asRecord(item, `accounting.paymentEntry.amend.references[${idx}]`);
        const refType = requireString(rec, 'reference_type', `references[${idx}]`);
        if (refType !== 'purchase_invoice' && refType !== 'sales_order') {
          throw new Error(`INVALID_REFERENCE_TYPE: '${refType}'`);
        }
        const alloc = requireInt(rec, 'allocated_piasters', `references[${idx}]`);
        if (alloc <= 0) {
          throw new Error(`references[${idx}].allocated_piasters must be > 0`);
        }
        return {
          reference_type: refType,
          reference_id: requireString(rec, 'reference_id', `references[${idx}]`),
          allocated_piasters: alloc,
        };
      });
    }
    const billAllocs =
      obj['bill_allocations'] !== undefined
        ? parseBillAllocations(obj['bill_allocations'], 'supplier', 'accounting.paymentEntry.amend')
        : undefined;
    return {
      payment_entry_id: requireString(obj, 'payment_entry_id', 'accounting.paymentEntry.amend'),
      payment_account_role: roleRaw as ExpensePaymentAccountRole | undefined,
      paid_account_id: optionalString(obj, 'paid_account_id'),
      paid_amount_piasters: paidAmt,
      posting_date: postDateRaw ? parseIsoYearMonth(postDateRaw).datePart : undefined,
      cost_center_id: optionalString(obj, 'cost_center_id'),
      notes: optionalString(obj, 'notes'),
      references: parsedRefs,
      bill_allocations: billAllocs,
    };
  },
  getEntityId(_input, output) {
    return output.payment_entry_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'accounting.paymentEntry.amend');

    const orig = ctx.db
      .prepare('SELECT * FROM payment_entries WHERE id = ?')
      .get(input.payment_entry_id) as unknown as PaymentEntryDbRow | undefined;
    if (!orig) {
      throw new Error(`PAYMENT_ENTRY_NOT_FOUND: '${input.payment_entry_id}'`);
    }
    if (orig.docstatus !== 2) {
      throw new Error(
        `PAYMENT_ENTRY_NOT_CANCELLED: '${orig.voucher_number}' has docstatus=${String(orig.docstatus)}`,
      );
    }

    const origRefs = ctx.db
      .prepare(
        `SELECT reference_type, reference_id, allocated_piasters
         FROM payment_entry_references
         WHERE payment_entry_id = ?
         ORDER BY rowid ASC`,
      )
      .all(orig.id) as unknown as PaymentEntryReferenceInput[];

    const v27Active = isV27SchemaApplied(ctx.db);
    const origBillAllocs = v27Active
      ? (ctx.db
          .prepare(
            `SELECT supplier_bill_id, allocated_piasters
             FROM supplier_bill_payment_allocations
             WHERE payment_entry_id = ?
             ORDER BY rowid ASC`,
          )
          .all(orig.id) as unknown as SupplierBillAllocationInput[])
      : [];

    const nextPaid = input.paid_amount_piasters ?? orig.paid_amount_piasters;
    const rawRefs = input.references ?? origRefs;
    const { references } = parsePaymentReferences(
      rawRefs,
      orig.party_type,
      nextPaid,
      'accounting.paymentEntry.amend',
    );
    const nextBillAllocs = input.bill_allocations ?? origBillAllocs;
    if (nextBillAllocs.length > 0 && orig.party_type !== 'supplier') {
      throw new Error('BILL_ALLOCATION_SUPPLIER_ONLY: bill_allocations only applies to supplier payments');
    }
    const allocatedAmount =
      references.reduce((s, r) => s + r.allocated_piasters, 0) +
      nextBillAllocs.reduce((s, b) => s + b.allocated_piasters, 0);
    if (allocatedAmount > nextPaid) {
      throw new Error(
        `ALLOCATION_EXCEEDS_PAYMENT: sum(allocated_piasters)=${allocatedAmount} > paid_amount_piasters=${nextPaid}`,
      );
    }
    const unallocatedAmount = nextPaid - allocatedAmount;

    const nextPaidAccountId = input.paid_account_id ?? orig.paid_account_id ?? null;
    const customAccount = nextPaidAccountId
      ? resolveSelectableCashOrCustodyAccount(ctx.db, nextPaidAccountId)
      : null;
    const nextRole =
      input.payment_account_role ??
      (customAccount?.system_role &&
      VALID_PAYMENT_ACCOUNT_ROLES.has(customAccount.system_role as ExpensePaymentAccountRole)
        ? (customAccount.system_role as ExpensePaymentAccountRole)
        : orig.payment_account_role);
    const nextDate = input.posting_date ?? orig.posting_date;
    const nextNotes = input.notes !== undefined ? input.notes : orig.notes;
    const nextCcRaw = input.cost_center_id ?? orig.cost_center_id;
    const nextCc = nextCcRaw ? validateLeafCostCenterOrThrow(ctx.db, nextCcRaw) : null;

    const newPeId = `pe_${crypto.randomUUID()}`;
    const newVoucherNumber = generateAmendedVoucherNumber(
      ctx.db,
      'payment_entries',
      orig.voucher_number,
    );
    const createdAt = new Date().toISOString();

    if (v27Active) {
      ctx.db
        .prepare(
          `INSERT INTO payment_entries (
            id, voucher_number, branch_id, payment_type, party_type, party_id,
            payment_account_role, paid_account_id, cost_center_id, posting_date,
            paid_amount_piasters, allocated_amount_piasters, unallocated_amount_piasters,
            docstatus, amended_from, journal_entry_id, reversal_journal_entry_id,
            notes, idempotency_key, created_by, created_at, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?, ?, ?, NULL)`,
        )
        .run(
          newPeId,
          newVoucherNumber,
          orig.branch_id,
          orig.payment_type,
          orig.party_type,
          orig.party_id,
          nextRole,
          customAccount?.id ?? null,
          nextCc,
          nextDate,
          nextPaid,
          allocatedAmount,
          unallocatedAmount,
          orig.id,
          nextNotes ?? null,
          ctx.dryRun ? `dry_pe_amend_${ctx.idempotencyKey}` : `pe_amend_${ctx.idempotencyKey}`,
          ctx.actorId ?? 'user_owner_default',
          createdAt,
        );
    } else {
      ctx.db
        .prepare(
          `INSERT INTO payment_entries (
            id, voucher_number, branch_id, payment_type, party_type, party_id,
            payment_account_role, cost_center_id, posting_date,
            paid_amount_piasters, allocated_amount_piasters, unallocated_amount_piasters,
            docstatus, amended_from, journal_entry_id, reversal_journal_entry_id,
            notes, idempotency_key, created_by, created_at, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?, ?, ?, NULL)`,
        )
        .run(
          newPeId,
          newVoucherNumber,
          orig.branch_id,
          orig.payment_type,
          orig.party_type,
          orig.party_id,
          nextRole,
          nextCc,
          nextDate,
          nextPaid,
          allocatedAmount,
          unallocatedAmount,
          orig.id,
          nextNotes ?? null,
          ctx.dryRun ? `dry_pe_amend_${ctx.idempotencyKey}` : `pe_amend_${ctx.idempotencyKey}`,
          ctx.actorId ?? 'user_owner_default',
          createdAt,
        );
    }

    const insertRef = ctx.db.prepare(
      `INSERT INTO payment_entry_references (
        id, payment_entry_id, reference_type, reference_id, allocated_piasters, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const ref of references) {
      insertRef.run(
        `per_${crypto.randomUUID()}`,
        newPeId,
        ref.reference_type,
        ref.reference_id,
        ref.allocated_piasters,
        createdAt,
      );
    }

    if (nextBillAllocs.length > 0 && v27Active) {
      const insertBillAlloc = ctx.db.prepare(
        `INSERT INTO supplier_bill_payment_allocations (
          id, payment_entry_id, supplier_bill_id, allocated_piasters, created_at
        ) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const balloc of nextBillAllocs) {
        insertBillAlloc.run(
          `sbpa_${crypto.randomUUID()}`,
          newPeId,
          balloc.supplier_bill_id,
          balloc.allocated_piasters,
          createdAt,
        );
      }
    }

    return {
      payment_entry_id: newPeId,
      voucher_number: newVoucherNumber,
      branch_id: orig.branch_id,
      payment_type: orig.payment_type,
      party_type: orig.party_type,
      party_id: orig.party_id,
      payment_account_role: nextRole,
      paid_account_id: customAccount?.id ?? null,
      cost_center_id: nextCc,
      posting_date: nextDate,
      paid_amount_piasters: nextPaid,
      allocated_amount_piasters: allocatedAmount,
      unallocated_amount_piasters: unallocatedAmount,
      docstatus: 0,
      amended_from: orig.id,
      journal_entry_id: null,
      reversal_journal_entry_id: null,
      references,
      bill_allocations: nextBillAllocs,
    };
  },
});

export interface PaymentEntryListInput {
  branch_id?: string;
  party_type?: 'customer' | 'supplier';
  party_id?: string;
  docstatus?: 0 | 1 | 2;
  limit: number;
}

export interface PaymentEntryListOutput {
  payment_entries: PaymentEntryRecordOutput[];
}

export const accountingPaymentEntryListAction = defineAction<
  PaymentEntryListInput,
  PaymentEntryListOutput
>({
  name: 'accounting.paymentEntry.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List AR/AP Payment Entries with their invoice/order allocations',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'payment_entry',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.paymentEntry.list');
    const pt = optionalString(obj, 'party_type');
    if (pt && pt !== 'customer' && pt !== 'supplier') {
      throw new Error("party_type must be 'customer' or 'supplier'");
    }
    const ds = optionalInt(obj, 'docstatus');
    if (ds !== undefined && ds !== 0 && ds !== 1 && ds !== 2) {
      throw new Error('docstatus must be 0, 1, or 2');
    }
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      party_type: pt as 'customer' | 'supplier' | undefined,
      party_id: optionalString(obj, 'party_id'),
      docstatus: ds,
      limit: Math.max(1, Math.min(500, optionalInt(obj, 'limit') ?? 100)),
    };
  },
  getEntityId(input) {
    return input.party_id ?? input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.party_type) {
      clauses.push('party_type = ?');
      params.push(input.party_type);
    }
    if (input.party_id) {
      clauses.push('party_id = ?');
      params.push(input.party_id);
    }
    if (input.docstatus !== undefined) {
      clauses.push('docstatus = ?');
      params.push(input.docstatus);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT * FROM payment_entries
         ${whereSql}
         ORDER BY posting_date DESC, created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params, input.limit) as unknown as PaymentEntryDbRow[];

    const refStmt = ctx.db.prepare(
      `SELECT reference_type, reference_id, allocated_piasters
       FROM payment_entry_references
       WHERE payment_entry_id = ?
       ORDER BY rowid ASC`,
    );

    const v27List = isV27SchemaApplied(ctx.db);
    const billAllocStmt = v27List
      ? ctx.db.prepare(
          `SELECT supplier_bill_id, allocated_piasters
           FROM supplier_bill_payment_allocations
           WHERE payment_entry_id = ?
           ORDER BY rowid ASC`,
        )
      : null;

    return {
      payment_entries: rows.map((row) => ({
        payment_entry_id: row.id,
        voucher_number: row.voucher_number,
        branch_id: row.branch_id,
        payment_type: row.payment_type,
        party_type: row.party_type,
        party_id: row.party_id,
        payment_account_role: row.payment_account_role,
        paid_account_id: row.paid_account_id ?? null,
        cost_center_id: row.cost_center_id,
        posting_date: row.posting_date,
        paid_amount_piasters: Number(row.paid_amount_piasters),
        allocated_amount_piasters: Number(row.allocated_amount_piasters),
        unallocated_amount_piasters: Number(row.unallocated_amount_piasters),
        docstatus: row.docstatus,
        amended_from: row.amended_from,
        journal_entry_id: row.journal_entry_id,
        reversal_journal_entry_id: row.reversal_journal_entry_id,
        references: refStmt.all(row.id) as unknown as PaymentEntryReferenceInput[],
        bill_allocations: billAllocStmt
          ? (billAllocStmt.all(row.id) as unknown as SupplierBillAllocationInput[])
          : [],
      })),
    };
  },
});

export interface PartyStatementInput {
  party_type: 'supplier' | 'customer';
  party_id: string;
  branch_id?: string;
  from_date?: string;
  to_date?: string;
}

export interface PartyStatementLine {
  entry_date: string;
  entry_number: string;
  journal_entry_id: string;
  branch_id: string;
  reference_type: string;
  reference_id: string;
  description: string;
  debit_piasters: number;
  credit_piasters: number;
  running_balance_piasters: number;
}

export interface PartyOpenDocument {
  document_type: 'purchase_invoice' | 'supplier_bill' | 'sales_order';
  document_id: string;
  document_number: string;
  document_date: string;
  total_piasters: number;
  allocated_piasters: number;
  remaining_piasters: number;
  status: string;
}

export interface PartyUnallocatedAdvance {
  payment_entry_id: string;
  voucher_number: string;
  posting_date: string;
  paid_amount_piasters: number;
  unallocated_amount_piasters: number;
}

export interface PartyStatementOutput {
  party_type: 'supplier' | 'customer';
  party_id: string;
  party_name: string;
  branch_id: string;
  from_date: string | null;
  to_date: string | null;
  opening_balance_piasters: number;
  total_debit_piasters: number;
  total_credit_piasters: number;
  closing_balance_piasters: number;
  entries: PartyStatementLine[];
  open_invoices: PartyOpenDocument[];
  unallocated_advances: PartyUnallocatedAdvance[];
  gl_reconciliation: {
    subledger_balance_piasters: number;
    gl_balance_piasters: number;
    variance_piasters: number;
    ok: boolean;
  };
}

export const accountingPartyStatementAction = defineAction<
  PartyStatementInput,
  PartyStatementOutput
>({
  name: 'accounting.party.statement',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description:
    'Generate chronological Party Ledger Statement for a supplier or customer with open invoices, unallocated advances, and GL reconciliation',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'party_statement',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.party.statement');
    const partyType = requireString(obj, 'party_type', 'accounting.party.statement');
    if (partyType !== 'supplier' && partyType !== 'customer') {
      throw new Error("party_type must be 'supplier' or 'customer'");
    }
    const fromRaw = optionalString(obj, 'from_date');
    const toRaw = optionalString(obj, 'to_date');
    const fromDate = fromRaw ? parseIsoYearMonth(fromRaw).datePart : undefined;
    const toDate = toRaw ? parseIsoYearMonth(toRaw).datePart : undefined;
    if (fromDate && toDate && fromDate > toDate) {
      throw new Error('from_date must be <= to_date');
    }
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      party_type: partyType,
      party_id: requireString(obj, 'party_id', 'accounting.party.statement'),
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      from_date: fromDate,
      to_date: toDate,
    };
  },
  getEntityId(input) {
    return `${input.party_type}:${input.party_id}`;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    verifyAccountingChartIntegrity(ctx.db);

    let partyName: string;
    if (input.party_type === 'supplier') {
      const sup = ctx.db
        .prepare('SELECT id, name FROM suppliers WHERE id = ?')
        .get(input.party_id) as { id: string; name: string } | undefined;
      if (!sup) {
        throw new Error(`SUPPLIER_NOT_FOUND: '${input.party_id}'`);
      }
      partyName = sup.name;
    } else {
      const cust = ctx.db
        .prepare('SELECT id, name FROM customers WHERE id = ?')
        .get(input.party_id) as { id: string; name: string } | undefined;
      if (!cust) {
        throw new Error(`CUSTOMER_NOT_FOUND: '${input.party_id}'`);
      }
      partyName = cust.name;
    }

    const accountRole =
      input.party_type === 'supplier' ? 'supplier_payable' : 'customer_receivable';
    const signDelta = (debit: number, credit: number): number =>
      input.party_type === 'supplier' ? credit - debit : debit - credit;

    let openingBalance = 0;
    if (input.from_date) {
      const openRow = ctx.db
        .prepare(
          `SELECT COALESCE(SUM(jl.debit_piasters), 0) AS d,
                  COALESCE(SUM(jl.credit_piasters), 0) AS c
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.journal_entry_id
           JOIN accounts a ON a.id = jl.account_id
           WHERE a.system_role = ?
             AND jl.subledger_entity_type = ?
             AND jl.subledger_entity_id = ?
             AND (? IS NULL OR je.branch_id = ?)
             AND je.entry_date < ?`,
        )
        .get(
          accountRole,
          input.party_type,
          input.party_id,
          input.branch_id ?? null,
          input.branch_id ?? null,
          input.from_date,
        ) as { d: number; c: number } | undefined;
      openingBalance = signDelta(Number(openRow?.d ?? 0), Number(openRow?.c ?? 0));
    }

    const rawEntries = ctx.db
      .prepare(
        `SELECT je.entry_date, je.entry_number, je.id AS journal_entry_id, je.branch_id,
                je.reference_type, je.reference_id,
                COALESCE(jl.memo, je.description) AS description,
                jl.debit_piasters, jl.credit_piasters
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE a.system_role = ?
           AND jl.subledger_entity_type = ?
           AND jl.subledger_entity_id = ?
           AND (? IS NULL OR je.branch_id = ?)
           AND (? IS NULL OR je.entry_date >= ?)
           AND (? IS NULL OR je.entry_date <= ?)
         ORDER BY je.entry_date ASC, je.created_at ASC, je.rowid ASC, jl.rowid ASC`,
      )
      .all(
        accountRole,
        input.party_type,
        input.party_id,
        input.branch_id ?? null,
        input.branch_id ?? null,
        input.from_date ?? null,
        input.from_date ?? null,
        input.to_date ?? null,
        input.to_date ?? null,
      ) as Array<{
      entry_date: string;
      entry_number: string;
      journal_entry_id: string;
      branch_id: string;
      reference_type: string;
      reference_id: string;
      description: string;
      debit_piasters: number;
      credit_piasters: number;
    }>;

    let running = openingBalance;
    let totalDebit = 0;
    let totalCredit = 0;
    const entries: PartyStatementLine[] = rawEntries.map((r) => {
      const debit = Number(r.debit_piasters);
      const credit = Number(r.credit_piasters);
      totalDebit += debit;
      totalCredit += credit;
      running += signDelta(debit, credit);
      return {
        entry_date: r.entry_date,
        entry_number: r.entry_number,
        journal_entry_id: r.journal_entry_id,
        branch_id: r.branch_id,
        reference_type: r.reference_type,
        reference_id: r.reference_id,
        description: r.description,
        debit_piasters: debit,
        credit_piasters: credit,
        running_balance_piasters: running,
      };
    });

    const openInvoices: PartyOpenDocument[] = [];
    let openDocumentsSum = 0;

    if (input.party_type === 'supplier') {
      const invRows = ctx.db
        .prepare(
          `SELECT id, invoice_number, invoice_date, total_piasters, paid_amount_piasters, status
           FROM purchase_invoices
           WHERE supplier_id = ?
             AND docstatus = 1
             AND status <> 'reversed'
             AND (? IS NULL OR branch_id = ?)
             AND (? IS NULL OR invoice_date <= ?)
           ORDER BY invoice_date ASC, rowid ASC`,
        )
        .all(
          input.party_id,
          input.branch_id ?? null,
          input.branch_id ?? null,
          input.to_date ?? null,
          input.to_date ?? null,
        ) as Array<{
        id: string;
        invoice_number: string;
        invoice_date: string;
        total_piasters: number;
        paid_amount_piasters: number;
        status: string;
      }>;

      for (const inv of invRows) {
        let futureAlloc = 0;
        if (input.to_date) {
          const futRow = ctx.db
            .prepare(
              `SELECT COALESCE(SUM(per.allocated_piasters), 0) AS amt
               FROM payment_entry_references per
               JOIN payment_entries pe ON pe.id = per.payment_entry_id
               WHERE per.reference_type = 'purchase_invoice'
                 AND per.reference_id = ?
                 AND pe.docstatus = 1
                 AND pe.posting_date > ?`,
            )
            .get(inv.id, input.to_date) as { amt: number } | undefined;
          futureAlloc = Number(futRow?.amt ?? 0);
        }
        const allocated = Math.max(0, Number(inv.paid_amount_piasters) - futureAlloc);
        const remaining = Math.max(0, Number(inv.total_piasters) - allocated);
        openDocumentsSum += remaining;
        if (remaining > 0 || inv.status !== 'paid') {
          openInvoices.push({
            document_type: 'purchase_invoice',
            document_id: inv.id,
            document_number: inv.invoice_number,
            document_date: inv.invoice_date,
            total_piasters: Number(inv.total_piasters),
            allocated_piasters: allocated,
            remaining_piasters: remaining,
            status: inv.status,
          });
        }
      }

      if (isV27SchemaApplied(ctx.db)) {
        const billRows = ctx.db
          .prepare(
            `SELECT id, bill_number, bill_date, total_piasters, paid_amount_piasters, status
             FROM supplier_bills
             WHERE supplier_id = ?
               AND docstatus = 1
               AND status <> 'cancelled'
               AND (? IS NULL OR branch_id = ?)
               AND (? IS NULL OR bill_date <= ?)
             ORDER BY bill_date ASC, rowid ASC`,
          )
          .all(
            input.party_id,
            input.branch_id ?? null,
            input.branch_id ?? null,
            input.to_date ?? null,
            input.to_date ?? null,
          ) as Array<{
          id: string;
          bill_number: string;
          bill_date: string;
          total_piasters: number;
          paid_amount_piasters: number;
          status: string;
        }>;

        for (const bill of billRows) {
          let futureAlloc = 0;
          if (input.to_date) {
            const futRow = ctx.db
              .prepare(
                `SELECT COALESCE(SUM(sbpa.allocated_piasters), 0) AS amt
                 FROM supplier_bill_payment_allocations sbpa
                 JOIN payment_entries pe ON pe.id = sbpa.payment_entry_id
                 WHERE sbpa.supplier_bill_id = ?
                   AND pe.docstatus = 1
                   AND pe.posting_date > ?`,
              )
              .get(bill.id, input.to_date) as { amt: number } | undefined;
            futureAlloc = Number(futRow?.amt ?? 0);
          }
          const allocated = Math.max(0, Number(bill.paid_amount_piasters) - futureAlloc);
          const remaining = Math.max(0, Number(bill.total_piasters) - allocated);
          openDocumentsSum += remaining;
          if (remaining > 0 || bill.status !== 'paid') {
            openInvoices.push({
              document_type: 'supplier_bill',
              document_id: bill.id,
              document_number: bill.bill_number,
              document_date: bill.bill_date,
              total_piasters: Number(bill.total_piasters),
              allocated_piasters: allocated,
              remaining_piasters: remaining,
              status: bill.status,
            });
          }
        }
      }
    } else {
      const ordRows = ctx.db
        .prepare(
          `SELECT id, order_number, substr(created_at, 1, 10) AS order_date,
                  total_piasters, rounding_piasters, paid_piasters, amount_due_piasters, status
           FROM orders
           WHERE customer_id = ?
             AND status IN ('partially_paid', 'completed', 'out_with_courier')
             AND (? IS NULL OR branch_id = ?)
             AND (? IS NULL OR substr(created_at, 1, 10) <= ?)
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(
          input.party_id,
          input.branch_id ?? null,
          input.branch_id ?? null,
          input.to_date ?? null,
          input.to_date ?? null,
        ) as Array<{
        id: string;
        order_number: string;
        order_date: string;
        total_piasters: number;
        rounding_piasters: number;
        paid_piasters: number;
        amount_due_piasters: number;
        status: string;
      }>;

      for (const ord of ordRows) {
        let futureAlloc = 0;
        if (input.to_date) {
          const futRow = ctx.db
            .prepare(
              `SELECT COALESCE(SUM(per.allocated_piasters), 0) AS amt
               FROM payment_entry_references per
               JOIN payment_entries pe ON pe.id = per.payment_entry_id
               WHERE per.reference_type = 'sales_order'
                 AND per.reference_id = ?
                 AND pe.docstatus = 1
                 AND pe.posting_date > ?`,
            )
            .get(ord.id, input.to_date) as { amt: number } | undefined;
          futureAlloc = Number(futRow?.amt ?? 0);
        }
        const remaining = Number(ord.amount_due_piasters) + futureAlloc;
        const allocated = Math.max(0, Number(ord.paid_piasters) - futureAlloc);
        openDocumentsSum += remaining;
        if (remaining > 0) {
          openInvoices.push({
            document_type: 'sales_order',
            document_id: ord.id,
            document_number: ord.order_number,
            document_date: ord.order_date,
            total_piasters: Number(ord.total_piasters) + Number(ord.rounding_piasters),
            allocated_piasters: allocated,
            remaining_piasters: remaining,
            status: ord.status,
          });
        }
      }
    }

    const advRows = ctx.db
      .prepare(
        `SELECT id, voucher_number, posting_date, paid_amount_piasters, unallocated_amount_piasters
         FROM payment_entries
         WHERE party_type = ?
           AND party_id = ?
           AND docstatus = 1
           AND unallocated_amount_piasters > 0
           AND (? IS NULL OR branch_id = ?)
           AND (? IS NULL OR posting_date <= ?)
         ORDER BY posting_date ASC, rowid ASC`,
      )
      .all(
        input.party_type,
        input.party_id,
        input.branch_id ?? null,
        input.branch_id ?? null,
        input.to_date ?? null,
        input.to_date ?? null,
      ) as Array<{
      id: string;
      voucher_number: string;
      posting_date: string;
      paid_amount_piasters: number;
      unallocated_amount_piasters: number;
    }>;

    let unallocatedSum = 0;
    const unallocatedAdvances: PartyUnallocatedAdvance[] = advRows.map((a) => {
      const unalloc = Number(a.unallocated_amount_piasters);
      unallocatedSum += unalloc;
      return {
        payment_entry_id: a.id,
        voucher_number: a.voucher_number,
        posting_date: a.posting_date,
        paid_amount_piasters: Number(a.paid_amount_piasters),
        unallocated_amount_piasters: unalloc,
      };
    });

    const glAsOfRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_piasters), 0) AS d,
                COALESCE(SUM(jl.credit_piasters), 0) AS c
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE a.system_role = ?
           AND jl.subledger_entity_type = ?
           AND jl.subledger_entity_id = ?
           AND (? IS NULL OR je.branch_id = ?)
           AND (? IS NULL OR je.entry_date <= ?)`,
      )
      .get(
        accountRole,
        input.party_type,
        input.party_id,
        input.branch_id ?? null,
        input.branch_id ?? null,
        input.to_date ?? null,
        input.to_date ?? null,
      ) as { d: number; c: number } | undefined;

    const glBalance = signDelta(Number(glAsOfRow?.d ?? 0), Number(glAsOfRow?.c ?? 0));
    const subledgerBalance = openDocumentsSum - unallocatedSum;
    const variance = subledgerBalance - glBalance;

    return {
      party_type: input.party_type,
      party_id: input.party_id,
      party_name: partyName,
      branch_id: input.branch_id ?? 'all',
      from_date: input.from_date ?? null,
      to_date: input.to_date ?? null,
      opening_balance_piasters: openingBalance,
      total_debit_piasters: totalDebit,
      total_credit_piasters: totalCredit,
      closing_balance_piasters: running,
      entries,
      open_invoices: openInvoices,
      unallocated_advances: unallocatedAdvances,
      gl_reconciliation: {
        subledger_balance_piasters: subledgerBalance,
        gl_balance_piasters: glBalance,
        variance_piasters: variance,
        ok: variance === 0,
      },
    };
  },
});

// ============================================================
// 6. FISCAL YEARS, PERIOD CLOSING VOUCHER (3030), & OWNER-PIN REOPEN
// ============================================================
export interface FiscalYearRecord {
  id: string;
  name: string;
  year_start_date: string;
  year_end_date: string;
  is_short_year: 0 | 1;
  status: 'open' | 'closed';
  is_default: 0 | 1;
  created_at: string;
}

export interface FiscalYearListInput {
  status?: 'open' | 'closed';
}

export interface FiscalYearListOutput {
  fiscal_years: FiscalYearRecord[];
}

export const accountingFiscalYearListAction = defineAction<
  FiscalYearListInput,
  FiscalYearListOutput
>({
  name: 'accounting.fiscalYear.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List all configured fiscal years',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'fiscal_year',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.fiscalYear.list');
    const st = optionalString(obj, 'status');
    if (st && st !== 'open' && st !== 'closed') {
      throw new Error("status must be 'open' or 'closed'");
    }
    return { status: st as 'open' | 'closed' | undefined };
  },
  getEntityId() {
    return 'fiscal_years';
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const rows = (
      input.status
        ? ctx.db
            .prepare(
              'SELECT * FROM fiscal_years WHERE status = ? ORDER BY year_start_date DESC',
            )
            .all(input.status)
        : ctx.db.prepare('SELECT * FROM fiscal_years ORDER BY year_start_date DESC').all()
    ) as unknown as FiscalYearRecord[];
    return { fiscal_years: rows };
  },
});

export interface FiscalYearCreateInput {
  name: string;
  year_start_date: string;
  year_end_date: string;
  is_short_year: 0 | 1;
  is_default: 0 | 1;
}

export interface FiscalYearCreateOutput {
  fiscal_year_id: string;
  name: string;
  year_start_date: string;
  year_end_date: string;
  is_short_year: 0 | 1;
  status: 'open';
  is_default: 0 | 1;
  created_at: string;
}

export const accountingFiscalYearCreateAction = defineAction<
  FiscalYearCreateInput,
  FiscalYearCreateOutput
>({
  name: 'accounting.fiscalYear.create',
  module: 'accounting',
  permissionCode: 'accounting.period.manage',
  description:
    'Create a non-overlapping fiscal year (standard ~1-year or explicit short year)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'fiscal_year',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.fiscalYear.create');
    const startDate = parseIsoYearMonth(
      requireString(obj, 'year_start_date', 'accounting.fiscalYear.create'),
    ).datePart;
    const endDate = parseIsoYearMonth(
      requireString(obj, 'year_end_date', 'accounting.fiscalYear.create'),
    ).datePart;
    if (startDate > endDate) {
      throw new Error('year_start_date must be <= year_end_date');
    }
    return {
      name: requireString(obj, 'name', 'accounting.fiscalYear.create'),
      year_start_date: startDate,
      year_end_date: endDate,
      is_short_year: optionalBoolean(obj, 'is_short_year') ? 1 : 0,
      is_default: optionalBoolean(obj, 'is_default') ? 1 : 0,
    };
  },
  getEntityId(_input, output) {
    return output.fiscal_year_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.fiscal.manage', 'accounting.fiscalYear.create');

    const dupName = ctx.db
      .prepare('SELECT id FROM fiscal_years WHERE name = ?')
      .get(input.name) as { id: string } | undefined;
    if (dupName) {
      throw new Error(`FISCAL_YEAR_NAME_EXISTS: fiscal year '${input.name}' already exists`);
    }

    const overlap = ctx.db
      .prepare(
        `SELECT id, name, year_start_date, year_end_date
         FROM fiscal_years
         WHERE year_start_date <= ? AND year_end_date >= ?
         LIMIT 1`,
      )
      .get(input.year_end_date, input.year_start_date) as
      | { id: string; name: string; year_start_date: string; year_end_date: string }
      | undefined;
    if (overlap) {
      throw new Error(
        `FISCAL_YEAR_OVERLAP: range ${input.year_start_date}..${input.year_end_date} overlaps existing fiscal year '${overlap.name}' (${overlap.year_start_date}..${overlap.year_end_date})`,
      );
    }

    const spanDays = diffCalendarDays(input.year_start_date, input.year_end_date) + 1;
    if (input.is_short_year === 0 && (spanDays < 360 || spanDays > 370)) {
      throw new Error(
        `INVALID_FISCAL_YEAR_SPAN: span is ${spanDays} days; non-short fiscal years must span ~1 year (set is_short_year=true for custom/short spans)`,
      );
    }

    if (input.is_default === 1) {
      ctx.db.prepare('UPDATE fiscal_years SET is_default = 0 WHERE is_default = 1').run();
    }

    const fyId = `fy_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO fiscal_years (
          id, name, year_start_date, year_end_date, is_short_year, status, is_default, created_at
        ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(
        fyId,
        input.name,
        input.year_start_date,
        input.year_end_date,
        input.is_short_year,
        input.is_default,
        createdAt,
      );

    return {
      fiscal_year_id: fyId,
      name: input.name,
      year_start_date: input.year_start_date,
      year_end_date: input.year_end_date,
      is_short_year: input.is_short_year,
      status: 'open',
      is_default: input.is_default,
      created_at: createdAt,
    };
  },
});

interface PeriodClosingVoucherDbRow {
  id: string;
  voucher_number: string;
  branch_id: string;
  fiscal_year_id: string;
  period_start_date: string;
  period_end_date: string;
  closing_account_id: string;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  net_income_piasters: number;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  remarks: string | null;
  cancel_reason: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  created_by: string;
  created_at: string;
  submitted_at: string | null;
}

export interface PeriodClosingCreateInput {
  branch_id: string;
  fiscal_year_id: string;
  period_start_date: string;
  period_end_date: string;
  closing_account_id?: string;
  remarks?: string;
  save_as_draft: boolean;
}

export interface PeriodClosingOutput {
  period_closing_voucher_id: string;
  voucher_number: string;
  branch_id: string;
  fiscal_year_id: string;
  period_start_date: string;
  period_end_date: string;
  closing_account_id: string;
  docstatus: 0 | 1 | 2;
  net_income_piasters: number;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  closed_period_ids: string[];
}

function enumerateYearMonthsInRange(startIso: string, endIso: string): Array<{ year: number; month: number }> {
  const s = parseIsoYearMonth(startIso);
  const e = parseIsoYearMonth(endIso);
  const out: Array<{ year: number; month: number }> = [];
  let yr = s.year;
  let mo = s.month;
  while (yr < e.year || (yr === e.year && mo <= e.month)) {
    out.push({ year: yr, month: mo });
    mo += 1;
    if (mo > 12) {
      mo = 1;
      yr += 1;
    }
  }
  return out;
}

function assertStockVsGlParityZeroForBranch(
  db: DatabaseSync,
  branchId: string,
  asOfDate: string,
): void {
  const stockRow = db
    .prepare(
      `SELECT COALESCE(SUM(
         CASE
           WHEN sm.quantity_delta_base_units >= 0 THEN sm.cost_piasters_total
           ELSE -sm.cost_piasters_total
         END
       ), 0) AS stock_val
       FROM stock_movements sm
       JOIN warehouses w ON w.id = sm.warehouse_id
       WHERE w.branch_id = ?
         AND substr(sm.created_at, 1, 10) <= ?`,
    )
    .get(branchId, asOfDate) as { stock_val: number } | undefined;

  const glRow = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS gl_val
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE a.system_role = 'inventory_asset'
         AND je.branch_id = ?
         AND je.entry_date <= ?`,
    )
    .get(branchId, asOfDate) as { gl_val: number } | undefined;

  const stockVal = Number(stockRow?.stock_val ?? 0);
  const glVal = Number(glRow?.gl_val ?? 0);
  if (stockVal !== glVal) {
    throw new Error(
      `STOCK_GL_MISMATCH_BEFORE_CLOSE: branch '${branchId}' as of ${asOfDate} has stock valuation (${stockVal}) !== GL 1210 (${glVal}), variance=${stockVal - glVal}`,
    );
  }
}

function submitPeriodClosingVoucherInternal(
  ctx: ActionTransactionContext,
  pcv: PeriodClosingVoucherDbRow,
  idempotencySuffix: string,
): { journal_entry_id: string | null; net_income_piasters: number; closed_period_ids: string[] } {
  verifyAccountingChartIntegrity(ctx.db);

  // 1. Validate closing account is active, leaf (is_group = 0), and Equity or Liability
  const closingAcc = getAccountById(ctx.db, pcv.closing_account_id);
  if (Number(closingAcc.is_group ?? 0) === 1) {
    throw new Error(
      `INVALID_CLOSING_ACCOUNT: closing account '${closingAcc.code}' cannot be a group account`,
    );
  }
  if (closingAcc.account_type !== 'equity' && closingAcc.account_type !== 'liability') {
    throw new Error(
      `INVALID_CLOSING_ACCOUNT: closing account '${closingAcc.code}' must have account_type 'equity' or 'liability', got '${closingAcc.account_type}'`,
    );
  }

  // 2. Validate dates inside fiscal year
  const fy = ctx.db
    .prepare('SELECT id, name, year_start_date, year_end_date, status FROM fiscal_years WHERE id = ?')
    .get(pcv.fiscal_year_id) as
    | { id: string; name: string; year_start_date: string; year_end_date: string; status: string }
    | undefined;
  if (!fy) {
    throw new Error(`FISCAL_YEAR_NOT_FOUND: '${pcv.fiscal_year_id}'`);
  }
  if (pcv.period_start_date < fy.year_start_date || pcv.period_end_date > fy.year_end_date) {
    throw new Error(
      `PCV_DATES_OUTSIDE_FISCAL_YEAR: ${pcv.period_start_date}..${pcv.period_end_date} is outside fiscal year '${fy.name}' (${fy.year_start_date}..${fy.year_end_date})`,
    );
  }

  // 3. Reject if a later or overlapping submitted PCV exists for this branch
  const laterPcv = ctx.db
    .prepare(
      `SELECT id, voucher_number, period_end_date
       FROM period_closing_vouchers
       WHERE branch_id = ?
         AND docstatus = 1
         AND id <> ?
         AND period_end_date > ?
       LIMIT 1`,
    )
    .get(pcv.branch_id, pcv.id, pcv.period_end_date) as
    | { id: string; voucher_number: string; period_end_date: string }
    | undefined;
  if (laterPcv) {
    throw new Error(
      `FUTURE_CLOSING_VOUCHER_EXISTS: submitted PCV '${laterPcv.voucher_number}' already closes up to ${laterPcv.period_end_date}`,
    );
  }

  const overlappingPcv = ctx.db
    .prepare(
      `SELECT id, voucher_number, period_start_date, period_end_date
       FROM period_closing_vouchers
       WHERE branch_id = ?
         AND docstatus = 1
         AND id <> ?
         AND period_start_date <= ?
         AND period_end_date >= ?
       LIMIT 1`,
    )
    .get(pcv.branch_id, pcv.id, pcv.period_end_date, pcv.period_start_date) as
    | { id: string; voucher_number: string; period_start_date: string; period_end_date: string }
    | undefined;
  if (overlappingPcv) {
    throw new Error(
      `OVERLAPPING_CLOSING_VOUCHER_EXISTS: PCV '${overlappingPcv.voucher_number}' already covers ${overlappingPcv.period_start_date}..${overlappingPcv.period_end_date}`,
    );
  }

  // 3b. ERPNext sequential order guard: reject if an earlier month in this fiscal year is still open
  // or if unclosed P&L GL entries exist before period_start_date within this fiscal year.
  const fyStartYm = parseIsoYearMonth(fy.year_start_date);
  const pcvStartYm = parseIsoYearMonth(pcv.period_start_date);
  const fyStartKey = fyStartYm.year * 100 + fyStartYm.month;
  const pcvStartKey = pcvStartYm.year * 100 + pcvStartYm.month;

  if (pcvStartKey > fyStartKey) {
    const earlierOpenPeriod = ctx.db
      .prepare(
        `SELECT id, year, month
         FROM accounting_periods
         WHERE branch_id = ?
           AND status = 'open'
           AND (year * 100 + month) >= ?
           AND (year * 100 + month) < ?
         ORDER BY year ASC, month ASC
         LIMIT 1`,
      )
      .get(pcv.branch_id, fyStartKey, pcvStartKey) as
      | { id: string; year: number; month: number }
      | undefined;
    if (earlierOpenPeriod) {
      throw new Error(
        `PREVIOUS_PERIOD_NOT_CLOSED: earlier period ${String(earlierOpenPeriod.year)}-${String(earlierOpenPeriod.month).padStart(2, '0')} (${earlierOpenPeriod.id}) in fiscal year '${fy.name}' is still open; close periods sequentially`,
      );
    }
  }

  if (pcv.period_start_date > fy.year_start_date) {
    const earlierUnclosedGl = ctx.db
      .prepare(
        `SELECT je.entry_date
         FROM journal_entries je
         JOIN journal_lines jl ON jl.journal_entry_id = je.id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.branch_id = ?
           AND a.account_type IN ('revenue', 'expense')
           AND je.reference_type NOT IN ('period_close', 'period_closing_voucher', 'period_close_reversal', 'period_closing_voucher_reversal')
           AND je.entry_date >= ?
           AND je.entry_date < ?
           AND NOT EXISTS (
             SELECT 1
             FROM period_closing_vouchers prev
             WHERE prev.branch_id = je.branch_id
               AND prev.docstatus = 1
               AND prev.period_start_date <= je.entry_date
               AND prev.period_end_date >= je.entry_date
           )
         ORDER BY je.entry_date ASC
         LIMIT 1`,
      )
      .get(pcv.branch_id, fy.year_start_date, pcv.period_start_date) as
      | { entry_date: string }
      | undefined;
    if (earlierUnclosedGl) {
      throw new Error(
        `PREVIOUS_PERIOD_NOT_CLOSED: unclosed P&L entries exist starting ${earlierUnclosedGl.entry_date} before ${pcv.period_start_date}; close earlier periods first`,
      );
    }
  }

  // 4. Verify Stock-vs-GL parity === 0 as of period_end_date
  assertStockVsGlParityZeroForBranch(ctx.db, pcv.branch_id, pcv.period_end_date);

  // Verify GL balance in period range
  const balanceCheck = ctx.db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters), 0) AS d,
              COALESCE(SUM(jl.credit_piasters), 0) AS c
       FROM journal_entries je
       JOIN journal_lines jl ON jl.journal_entry_id = je.id
       WHERE je.branch_id = ?
         AND je.entry_date >= ?
         AND je.entry_date <= ?`,
    )
    .get(pcv.branch_id, pcv.period_start_date, pcv.period_end_date) as { d: number; c: number };
  if (Number(balanceCheck.d) !== Number(balanceCheck.c)) {
    throw new Error(
      `PERIOD_UNBALANCED: debits (${balanceCheck.d}) !== credits (${balanceCheck.c})`,
    );
  }

  // 5. Compute P&L balances grouped by (account_id, cost_center_id) — ERPNext dimension-wise closing
  const plRows = ctx.db
    .prepare(
      `SELECT a.id AS account_id,
              a.code AS account_code,
              a.account_type,
              jl.cost_center_id,
              COALESCE(SUM(jl.debit_piasters), 0) AS sum_debit,
              COALESCE(SUM(jl.credit_piasters), 0) AS sum_credit
       FROM journal_entries je
       JOIN journal_lines jl ON jl.journal_entry_id = je.id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.branch_id = ?
         AND je.entry_date >= ?
         AND je.entry_date <= ?
         AND a.account_type IN ('revenue', 'expense')
       GROUP BY a.id, a.code, a.account_type, jl.cost_center_id
       ORDER BY a.code ASC, jl.cost_center_id ASC`,
    )
    .all(pcv.branch_id, pcv.period_start_date, pcv.period_end_date) as Array<{
    account_id: string;
    account_code: string;
    account_type: 'revenue' | 'expense';
    cost_center_id: string | null;
    sum_debit: number;
    sum_credit: number;
  }>;

  const closingLines: JournalLineInput[] = [];
  const netByCostCenter = new Map<string, number>();
  let totalNetIncome = 0;

  for (const row of plRows) {
    const diff = Number(row.sum_credit) - Number(row.sum_debit);
    if (diff === 0) {
      continue;
    }
    totalNetIncome += diff;
    const ccKey = row.cost_center_id ?? '__NULL__';
    netByCostCenter.set(ccKey, (netByCostCenter.get(ccKey) ?? 0) + diff);

    if (diff > 0) {
      closingLines.push({
        account_id: row.account_id,
        cost_center_id: row.cost_center_id,
        debit_piasters: diff,
        credit_piasters: 0,
        memo: `PCV ${pcv.voucher_number} close ${row.account_code}`,
      });
    } else {
      closingLines.push({
        account_id: row.account_id,
        cost_center_id: row.cost_center_id,
        debit_piasters: 0,
        credit_piasters: Math.abs(diff),
        memo: `PCV ${pcv.voucher_number} close ${row.account_code}`,
      });
    }
  }

  for (const [ccKey, ccNet] of netByCostCenter.entries()) {
    if (ccNet === 0) {
      continue;
    }
    const ccId = ccKey === '__NULL__' ? null : ccKey;
    if (ccNet > 0) {
      closingLines.push({
        account_id: closingAcc.id,
        cost_center_id: ccId,
        debit_piasters: 0,
        credit_piasters: ccNet,
        memo: `PCV ${pcv.voucher_number} net income -> ${closingAcc.code}`,
      });
    } else {
      closingLines.push({
        account_id: closingAcc.id,
        cost_center_id: ccId,
        debit_piasters: Math.abs(ccNet),
        credit_piasters: 0,
        memo: `PCV ${pcv.voucher_number} net loss -> ${closingAcc.code}`,
      });
    }
  }

  const actorId = ctx.actorId ?? 'user_owner_default';
  let journalEntryId: string | null = null;
  if (closingLines.length > 0) {
    const posted = postBalancedJournalEntry(ctx.db, {
      branchId: pcv.branch_id,
      entryDate: pcv.period_end_date,
      description: `Period Closing Voucher ${pcv.voucher_number} (${pcv.period_start_date}..${pcv.period_end_date}) -> ${closingAcc.code}`,
      referenceType: 'period_closing_voucher',
      referenceId: pcv.id,
      idempotencyKey: ctx.dryRun ? `dry_pcv_je_${idempotencySuffix}` : `pcv_je_${idempotencySuffix}`,
      createdBy: actorId,
      lines: closingLines,
    });
    journalEntryId = posted.journal_entry_id;
  }

  // 7. Lock all accounting_periods in [period_start_date..period_end_date]
  const nowIso = new Date().toISOString();
  const monthsToLock = enumerateYearMonthsInRange(pcv.period_start_date, pcv.period_end_date);
  const closedPeriodIds: string[] = [];

  for (const ym of monthsToLock) {
    const existingPeriod = ctx.db
      .prepare(
        'SELECT id FROM accounting_periods WHERE branch_id = ? AND year = ? AND month = ?',
      )
      .get(pcv.branch_id, ym.year, ym.month) as { id: string } | undefined;

    const pid =
      existingPeriod?.id ??
      `period_${pcv.branch_id}_${String(ym.year)}_${String(ym.month).padStart(2, '0')}`;
    if (!existingPeriod) {
      ctx.db
        .prepare(
          `INSERT INTO accounting_periods (
            id, branch_id, year, month, status, closed_at, closed_by, fiscal_year_id
          ) VALUES (?, ?, ?, ?, 'closed', ?, ?, ?)`,
        )
        .run(pid, pcv.branch_id, ym.year, ym.month, nowIso, actorId, pcv.fiscal_year_id);
    } else {
      ctx.db
        .prepare(
          `UPDATE accounting_periods
           SET status = 'closed',
               closed_at = COALESCE(closed_at, ?),
               closed_by = COALESCE(closed_by, ?),
               fiscal_year_id = ?
           WHERE id = ?`,
        )
        .run(nowIso, actorId, pcv.fiscal_year_id, pid);
    }
    closedPeriodIds.push(pid);
  }

  ctx.db
    .prepare(
      `UPDATE period_closing_vouchers
       SET docstatus = 1,
           net_income_piasters = ?,
           journal_entry_id = ?,
           submitted_at = ?
       WHERE id = ?`,
    )
    .run(totalNetIncome, journalEntryId, nowIso, pcv.id);

  // 8. If closing reaches fiscal_year.year_end_date for all active branches, mark fiscal_year closed
  if (pcv.period_end_date === fy.year_end_date) {
    const unclosedBranches = ctx.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM branches b
         WHERE b.is_active = 1
           AND NOT EXISTS (
             SELECT 1
             FROM period_closing_vouchers p
             WHERE p.branch_id = b.id
               AND p.fiscal_year_id = ?
               AND p.docstatus = 1
               AND p.period_end_date >= ?
           )`,
      )
      .get(fy.id, fy.year_end_date) as { cnt: number } | undefined;
    if (Number(unclosedBranches?.cnt ?? 0) === 0) {
      ctx.db.prepare("UPDATE fiscal_years SET status = 'closed' WHERE id = ?").run(fy.id);
    }
  }

  return {
    journal_entry_id: journalEntryId,
    net_income_piasters: totalNetIncome,
    closed_period_ids: closedPeriodIds,
  };
}

export const accountingPeriodClosingCreateAction = defineAction<
  PeriodClosingCreateInput,
  PeriodClosingOutput
>({
  name: 'accounting.periodClosing.create',
  module: 'accounting',
  permissionCode: 'accounting.period.close',
  description:
    'Create a Period Closing Voucher closing P&L dimension-wise into Retained Earnings (3030) with Stock-vs-GL=0 pre-check',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'period_closing_voucher',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.periodClosing.create');
    const startDate = parseIsoYearMonth(
      requireString(obj, 'period_start_date', 'accounting.periodClosing.create'),
    ).datePart;
    const endDate = parseIsoYearMonth(
      requireString(obj, 'period_end_date', 'accounting.periodClosing.create'),
    ).datePart;
    if (startDate > endDate) {
      throw new Error('period_start_date must be <= period_end_date');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.periodClosing.create'),
      fiscal_year_id: requireString(obj, 'fiscal_year_id', 'accounting.periodClosing.create'),
      period_start_date: startDate,
      period_end_date: endDate,
      closing_account_id: optionalString(obj, 'closing_account_id'),
      remarks: optionalString(obj, 'remarks'),
      save_as_draft: optionalBoolean(obj, 'save_as_draft'),
    };
  },
  getEntityId(_input, output) {
    return output.period_closing_voucher_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.fiscal.manage', 'accounting.periodClosing.create');

    const closingAccountId =
      input.closing_account_id ?? getAccountBySystemRole(ctx.db, 'retained_earnings').id;

    // Validate closing account & fiscal year eagerly even for drafts
    const closingAcc = getAccountById(ctx.db, closingAccountId);
    if (
      Number(closingAcc.is_group ?? 0) === 1 ||
      (closingAcc.account_type !== 'equity' && closingAcc.account_type !== 'liability')
    ) {
      throw new Error(
        `INVALID_CLOSING_ACCOUNT: closing account '${closingAcc.code}' must be an active non-group equity/liability account`,
      );
    }

    const fy = ctx.db
      .prepare('SELECT id, name, year_start_date, year_end_date FROM fiscal_years WHERE id = ?')
      .get(input.fiscal_year_id) as
      | { id: string; name: string; year_start_date: string; year_end_date: string }
      | undefined;
    if (!fy) {
      throw new Error(`FISCAL_YEAR_NOT_FOUND: '${input.fiscal_year_id}'`);
    }
    if (input.period_start_date < fy.year_start_date || input.period_end_date > fy.year_end_date) {
      throw new Error(
        `PCV_DATES_OUTSIDE_FISCAL_YEAR: ${input.period_start_date}..${input.period_end_date} is outside fiscal year '${fy.name}'`,
      );
    }

    const pcvId = `pcv_${crypto.randomUUID()}`;
    const voucherNumber = generateSequentialVoucherNumber(
      ctx.db,
      'period_closing_vouchers',
      'PCV',
      input.period_end_date,
    );
    const createdAt = new Date().toISOString();
    const actorId = ctx.actorId ?? 'user_owner_default';

    ctx.db
      .prepare(
        `INSERT INTO period_closing_vouchers (
          id, voucher_number, branch_id, fiscal_year_id, period_start_date, period_end_date,
          closing_account_id, docstatus, amended_from, net_income_piasters,
          journal_entry_id, reversal_journal_entry_id, remarks,
          idempotency_key, created_by, created_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, NULL, NULL, ?, ?, ?, ?, NULL)`,
      )
      .run(
        pcvId,
        voucherNumber,
        input.branch_id,
        input.fiscal_year_id,
        input.period_start_date,
        input.period_end_date,
        closingAcc.id,
        input.remarks ?? null,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        actorId,
        createdAt,
      );

    if (input.save_as_draft) {
      return {
        period_closing_voucher_id: pcvId,
        voucher_number: voucherNumber,
        branch_id: input.branch_id,
        fiscal_year_id: input.fiscal_year_id,
        period_start_date: input.period_start_date,
        period_end_date: input.period_end_date,
        closing_account_id: closingAcc.id,
        docstatus: 0,
        net_income_piasters: 0,
        journal_entry_id: null,
        reversal_journal_entry_id: null,
        closed_period_ids: [],
      };
    }

    const pcvRow = ctx.db
      .prepare('SELECT * FROM period_closing_vouchers WHERE id = ?')
      .get(pcvId) as unknown as PeriodClosingVoucherDbRow;
    const submitted = submitPeriodClosingVoucherInternal(ctx, pcvRow, ctx.idempotencyKey);

    return {
      period_closing_voucher_id: pcvId,
      voucher_number: voucherNumber,
      branch_id: input.branch_id,
      fiscal_year_id: input.fiscal_year_id,
      period_start_date: input.period_start_date,
      period_end_date: input.period_end_date,
      closing_account_id: closingAcc.id,
      docstatus: 1,
      net_income_piasters: submitted.net_income_piasters,
      journal_entry_id: submitted.journal_entry_id,
      reversal_journal_entry_id: null,
      closed_period_ids: submitted.closed_period_ids,
    };
  },
});

export interface PeriodClosingSubmitInput {
  period_closing_voucher_id: string;
}

export const accountingPeriodClosingSubmitAction = defineAction<
  PeriodClosingSubmitInput,
  PeriodClosingOutput
>({
  name: 'accounting.periodClosing.submit',
  module: 'accounting',
  permissionCode: 'accounting.period.close',
  description: 'Submit a Draft Period Closing Voucher (docstatus = 0 -> 1)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'period_closing_voucher',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.periodClosing.submit');
    return {
      period_closing_voucher_id: requireString(
        obj,
        'period_closing_voucher_id',
        'accounting.periodClosing.submit',
      ),
    };
  },
  getEntityId(input) {
    return input.period_closing_voucher_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.fiscal.manage', 'accounting.periodClosing.submit');

    const pcv = ctx.db
      .prepare('SELECT * FROM period_closing_vouchers WHERE id = ?')
      .get(input.period_closing_voucher_id) as unknown as PeriodClosingVoucherDbRow | undefined;
    if (!pcv) {
      throw new Error(`PCV_NOT_FOUND: '${input.period_closing_voucher_id}'`);
    }
    if (pcv.docstatus !== 0) {
      throw new Error(
        `PCV_NOT_DRAFT: '${pcv.voucher_number}' has docstatus=${String(pcv.docstatus)}`,
      );
    }

    const submitted = submitPeriodClosingVoucherInternal(ctx, pcv, ctx.idempotencyKey);

    return {
      period_closing_voucher_id: pcv.id,
      voucher_number: pcv.voucher_number,
      branch_id: pcv.branch_id,
      fiscal_year_id: pcv.fiscal_year_id,
      period_start_date: pcv.period_start_date,
      period_end_date: pcv.period_end_date,
      closing_account_id: pcv.closing_account_id,
      docstatus: 1,
      net_income_piasters: submitted.net_income_piasters,
      journal_entry_id: submitted.journal_entry_id,
      reversal_journal_entry_id: null,
      closed_period_ids: submitted.closed_period_ids,
    };
  },
});

export interface PeriodClosingCancelInput {
  period_closing_voucher_id: string;
  cancel_reason: string;
  owner_pin: string;
  owner_user_id?: string;
}

export interface PeriodClosingCancelOutput {
  period_closing_voucher_id: string;
  voucher_number: string;
  branch_id: string;
  docstatus: 2;
  reversal_journal_entry_id: string | null;
  reopened_period_ids: string[];
  cancel_reason: string;
  cancelled_by: string;
  cancelled_at: string;
}

function verifyActiveOwnerPinForPeriodAction(
  ctx: ActionTransactionContext,
  ownerPin: string,
  ownerUserId?: string,
): string {
  let ownerToVerify: string | null = null;
  if (ownerUserId) {
    const explicitOwner = ctx.db
      .prepare(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1 AND r.code = 'owner'`,
      )
      .get(ownerUserId) as { id: string } | undefined;
    if (!explicitOwner) {
      throw new Error(
        `OWNER_PIN_REQUIRED: owner_user_id '${ownerUserId}' must be an active owner`,
      );
    }
    ownerToVerify = explicitOwner.id;
  } else if (ctx.actorType === 'user' && ctx.actorId) {
    const actorOwner = ctx.db
      .prepare(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1 AND r.code = 'owner'`,
      )
      .get(ctx.actorId) as { id: string } | undefined;
    ownerToVerify = actorOwner?.id ?? null;
  }
  if (!ownerToVerify) {
    const defaultOwner = ctx.db
      .prepare(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1 AND r.code = 'owner'
         ORDER BY CASE WHEN u.id = 'user_owner_default' THEN 0 ELSE 1 END, u.created_at ASC
         LIMIT 1`,
      )
      .get() as { id: string } | undefined;
    if (!defaultOwner) {
      throw new Error('OWNER_PIN_REQUIRED: no active owner account available to verify Owner PIN');
    }
    ownerToVerify = defaultOwner.id;
  }

  verifyDbUserPinWithLockout(ctx.db, {
    userId: ownerToVerify,
    rawPin: ownerPin,
  });
  return ownerToVerify;
}

export const accountingPeriodClosingCancelAction = defineAction<
  PeriodClosingCancelInput,
  PeriodClosingCancelOutput
>({
  name: 'accounting.periodClosing.cancel',
  module: 'accounting',
  permissionCode: 'accounting.period.close',
  description:
    'Cancel a submitted Period Closing Voucher (requires Owner PIN, erp.period.reopen, and erp.document.cancel), posting reversal GL and reopening locked periods',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'period_closing_voucher',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.periodClosing.cancel');
    return {
      period_closing_voucher_id: requireString(
        obj,
        'period_closing_voucher_id',
        'accounting.periodClosing.cancel',
      ),
      cancel_reason: requireString(obj, 'cancel_reason', 'accounting.periodClosing.cancel'),
      owner_pin: requireString(obj, 'owner_pin', 'accounting.periodClosing.cancel'),
      owner_user_id: optionalString(obj, 'owner_user_id'),
    };
  },
  getEntityId(input) {
    return input.period_closing_voucher_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'accounting.periodClosing.cancel');
    assertOwnerOrDelegatedCapability(ctx, 'erp.period.reopen', 'accounting.periodClosing.cancel');
    verifyActiveOwnerPinForPeriodAction(ctx, input.owner_pin, input.owner_user_id);

    const pcv = ctx.db
      .prepare('SELECT * FROM period_closing_vouchers WHERE id = ?')
      .get(input.period_closing_voucher_id) as unknown as PeriodClosingVoucherDbRow | undefined;
    if (!pcv) {
      throw new Error(`PCV_NOT_FOUND: '${input.period_closing_voucher_id}'`);
    }
    if (pcv.docstatus !== 1) {
      throw new Error(
        `PCV_NOT_SUBMITTED: '${pcv.voucher_number}' has docstatus=${String(pcv.docstatus)}`,
      );
    }

    const laterPcv = ctx.db
      .prepare(
        `SELECT id, voucher_number, period_end_date
         FROM period_closing_vouchers
         WHERE branch_id = ?
           AND docstatus = 1
           AND id <> ?
           AND period_end_date > ?
         LIMIT 1`,
      )
      .get(pcv.branch_id, pcv.id, pcv.period_end_date) as
      | { id: string; voucher_number: string; period_end_date: string }
      | undefined;
    if (laterPcv) {
      throw new Error(
        `FUTURE_CLOSING_VOUCHER_EXISTS: cannot cancel '${pcv.voucher_number}' while later PCV '${laterPcv.voucher_number}' (${laterPcv.period_end_date}) is submitted`,
      );
    }

    const endYm = parseIsoYearMonth(pcv.period_end_date);
    const endYmKey = endYm.year * 100 + endYm.month;
    const laterClosedPeriod = ctx.db
      .prepare(
        `SELECT id, year, month
         FROM accounting_periods
         WHERE branch_id = ?
           AND status = 'closed'
           AND (year * 100 + month) > ?
         ORDER BY year ASC, month ASC
         LIMIT 1`,
      )
      .get(pcv.branch_id, endYmKey) as { id: string; year: number; month: number } | undefined;
    if (laterClosedPeriod) {
      throw new Error(
        `FUTURE_PERIOD_OR_PCV_CLOSED: cannot cancel '${pcv.voucher_number}' while later period ${String(laterClosedPeriod.year)}-${String(laterClosedPeriod.month).padStart(2, '0')} (${laterClosedPeriod.id}) is closed`,
      );
    }

    const nowIso = new Date().toISOString();
    const actorId = ctx.actorId ?? 'user_owner_default';
    const months = enumerateYearMonthsInRange(pcv.period_start_date, pcv.period_end_date);
    const reopenedPeriodIds: string[] = [];

    // Reopen covered periods FIRST so trg_journal_entries_closed_period allows posting the clean reversal
    for (const ym of months) {
      const pRow = ctx.db
        .prepare('SELECT id FROM accounting_periods WHERE branch_id = ? AND year = ? AND month = ?')
        .get(pcv.branch_id, ym.year, ym.month) as { id: string } | undefined;
      if (pRow) {
        ctx.db
          .prepare(
            `UPDATE accounting_periods
             SET status = 'open',
                 reopened_at = ?,
                 reopened_by = ?,
                 reopen_reason = ?
             WHERE id = ?`,
          )
          .run(nowIso, actorId, input.cancel_reason, pRow.id);
        reopenedPeriodIds.push(pRow.id);
      }
    }

    let reversalJeId: string | null = null;
    if (pcv.journal_entry_id) {
      const rev = postReversalForJournalEntry(ctx.db, {
        originalJournalEntryId: pcv.journal_entry_id,
        branchId: pcv.branch_id,
        reversalDate: pcv.period_end_date,
        referenceType: 'period_closing_voucher_reversal',
        referenceId: pcv.id,
        description: `Cancel PCV ${pcv.voucher_number}: ${input.cancel_reason}`,
        idempotencyKey: ctx.dryRun
          ? `dry_pcv_rev_${ctx.idempotencyKey}`
          : `pcv_rev_${ctx.idempotencyKey}`,
        createdBy: actorId,
      });
      reversalJeId = rev.journal_entry_id;
    }

    ctx.db
      .prepare(
        `UPDATE period_closing_vouchers
         SET docstatus = 2,
             reversal_journal_entry_id = ?,
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversalJeId, input.cancel_reason, actorId, nowIso, pcv.id);

    ctx.db
      .prepare("UPDATE fiscal_years SET status = 'open' WHERE id = ? AND status = 'closed'")
      .run(pcv.fiscal_year_id);

    return {
      period_closing_voucher_id: pcv.id,
      voucher_number: pcv.voucher_number,
      branch_id: pcv.branch_id,
      docstatus: 2,
      reversal_journal_entry_id: reversalJeId,
      reopened_period_ids: reopenedPeriodIds,
      cancel_reason: input.cancel_reason,
      cancelled_by: actorId,
      cancelled_at: nowIso,
    };
  },
});

export interface PeriodClosingListInput {
  branch_id?: string;
  fiscal_year_id?: string;
  docstatus?: 0 | 1 | 2;
}

export interface PeriodClosingListOutput {
  period_closing_vouchers: PeriodClosingVoucherDbRow[];
}

export const accountingPeriodClosingListAction = defineAction<
  PeriodClosingListInput,
  PeriodClosingListOutput
>({
  name: 'accounting.periodClosing.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List Period Closing Vouchers filtered by branch_id, fiscal_year_id, and docstatus',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'period_closing_voucher',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.periodClosing.list');
    const ds = optionalInt(obj, 'docstatus');
    if (ds !== undefined && ds !== 0 && ds !== 1 && ds !== 2) {
      throw new Error('docstatus must be 0, 1, or 2');
    }
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      fiscal_year_id: optionalString(obj, 'fiscal_year_id'),
      docstatus: ds,
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.fiscal_year_id) {
      clauses.push('fiscal_year_id = ?');
      params.push(input.fiscal_year_id);
    }
    if (input.docstatus !== undefined) {
      clauses.push('docstatus = ?');
      params.push(input.docstatus);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT * FROM period_closing_vouchers
         ${whereSql}
         ORDER BY period_end_date DESC, created_at DESC`,
      )
      .all(...params) as unknown as PeriodClosingVoucherDbRow[];

    return { period_closing_vouchers: rows };
  },
});

export interface PeriodReopenInput {
  period_id?: string;
  branch_id?: string;
  year?: number;
  month?: number;
  owner_pin: string;
  owner_user_id?: string;
  reason: string;
}

export interface PeriodReopenOutput {
  period_id: string;
  branch_id: string;
  year: number;
  month: number;
  status: 'open';
  reopened_at: string;
  reopened_by: string;
  reopen_reason: string;
  reversal_journal_entry_ids: string[];
  cancelled_pcv_ids: string[];
}

export const accountingPeriodReopenAction = defineAction<PeriodReopenInput, PeriodReopenOutput>({
  name: 'accounting.period.reopen',
  module: 'accounting',
  permissionCode: 'accounting.period.close',
  description:
    'Safely reopen the latest closed accounting period with mandatory Owner PIN re-verification, reason, and clean reversal of any closing entry',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'accounting_period',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.period.reopen');
    const periodId = optionalString(obj, 'period_id');
    const branchId = optionalString(obj, 'branch_id');
    const year = optionalInt(obj, 'year');
    const month = optionalInt(obj, 'month');
    if (!periodId && (!branchId || year === undefined || month === undefined)) {
      throw new Error(
        'accounting.period.reopen requires either period_id OR (branch_id, year, month)',
      );
    }
    if (year !== undefined && year < 2020) {
      throw new Error('accounting.period.reopen.year must be >= 2020');
    }
    if (month !== undefined && (month < 1 || month > 12)) {
      throw new Error('accounting.period.reopen.month must be between 1 and 12');
    }
    return {
      period_id: periodId,
      branch_id: branchId,
      year,
      month,
      owner_pin: requireString(obj, 'owner_pin', 'accounting.period.reopen'),
      owner_user_id: optionalString(obj, 'owner_user_id'),
      reason: requireString(obj, 'reason', 'accounting.period.reopen'),
    };
  },
  getEntityId(_input, output) {
    return output.period_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.period.reopen', 'accounting.period.reopen');

    // ALWAYS verify valid Owner PIN against an active owner user
    let ownerToVerify: string | null = null;
    if (input.owner_user_id) {
      const explicitOwner = ctx.db
        .prepare(
          `SELECT u.id
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ? AND u.is_active = 1 AND r.code = 'owner'`,
        )
        .get(input.owner_user_id) as { id: string } | undefined;
      if (!explicitOwner) {
        throw new Error(
          `OWNER_PIN_REQUIRED: owner_user_id '${input.owner_user_id}' must be an active owner`,
        );
      }
      ownerToVerify = explicitOwner.id;
    } else if (ctx.actorType === 'user' && ctx.actorId) {
      const actorOwner = ctx.db
        .prepare(
          `SELECT u.id
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ? AND u.is_active = 1 AND r.code = 'owner'`,
        )
        .get(ctx.actorId) as { id: string } | undefined;
      ownerToVerify = actorOwner?.id ?? null;
    }
    if (!ownerToVerify) {
      const defaultOwner = ctx.db
        .prepare(
          `SELECT u.id
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.is_active = 1 AND r.code = 'owner'
           ORDER BY CASE WHEN u.id = 'user_owner_default' THEN 0 ELSE 1 END, u.created_at ASC
           LIMIT 1`,
        )
        .get() as { id: string } | undefined;
      if (!defaultOwner) {
        throw new Error('OWNER_PIN_REQUIRED: no active owner account available to verify Owner PIN');
      }
      ownerToVerify = defaultOwner.id;
    }

    verifyDbUserPinWithLockout(ctx.db, {
      userId: ownerToVerify,
      rawPin: input.owner_pin,
    });

    const periodRow = (
      input.period_id
        ? ctx.db
            .prepare(
              `SELECT id, branch_id, year, month, status, fiscal_year_id
               FROM accounting_periods
               WHERE id = ?`,
            )
            .get(input.period_id)
        : ctx.db
            .prepare(
              `SELECT id, branch_id, year, month, status, fiscal_year_id
               FROM accounting_periods
               WHERE branch_id = ? AND year = ? AND month = ?`,
            )
            .get(input.branch_id ?? '', input.year ?? 0, input.month ?? 0)
    ) as
      | {
          id: string;
          branch_id: string;
          year: number;
          month: number;
          status: 'open' | 'closed';
          fiscal_year_id: string | null;
        }
      | undefined;

    if (!periodRow) {
      throw new Error(
        `ACCOUNTING_PERIOD_NOT_FOUND: '${input.period_id ?? `${input.branch_id ?? ''}:${String(input.year)}-${String(input.month)}`}'`,
      );
    }
    if (periodRow.status !== 'closed') {
      throw new Error(
        `PERIOD_NOT_CLOSED: period ${String(periodRow.year)}-${String(periodRow.month).padStart(2, '0')} is currently '${periodRow.status}'`,
      );
    }

    const targetYmKey = periodRow.year * 100 + periodRow.month;
    const laterClosedPeriod = ctx.db
      .prepare(
        `SELECT id, year, month
         FROM accounting_periods
         WHERE branch_id = ?
           AND status = 'closed'
           AND (year * 100 + month) > ?
         LIMIT 1`,
      )
      .get(periodRow.branch_id, targetYmKey) as
      | { id: string; year: number; month: number }
      | undefined;
    if (laterClosedPeriod) {
      throw new Error(
        `FUTURE_PERIOD_OR_PCV_CLOSED: cannot reopen ${String(periodRow.year)}-${String(periodRow.month).padStart(2, '0')} while later period ${String(laterClosedPeriod.year)}-${String(laterClosedPeriod.month).padStart(2, '0')} is closed`,
      );
    }

    const targetMonthEnd = lastDayOfMonthIso(periodRow.year, periodRow.month);
    const laterSubmittedPcv = ctx.db
      .prepare(
        `SELECT id, voucher_number, period_end_date
         FROM period_closing_vouchers
         WHERE branch_id = ?
           AND docstatus = 1
           AND period_end_date > ?
         LIMIT 1`,
      )
      .get(periodRow.branch_id, targetMonthEnd) as
      | { id: string; voucher_number: string; period_end_date: string }
      | undefined;
    if (laterSubmittedPcv) {
      throw new Error(
        `FUTURE_PERIOD_OR_PCV_CLOSED: cannot reopen period while later PCV '${laterSubmittedPcv.voucher_number}' (${laterSubmittedPcv.period_end_date}) is submitted`,
      );
    }

    // Reopen period FIRST so trg_journal_entries_closed_period allows posting the closing reversal
    const reopenedAt = new Date().toISOString();
    const actorId = ctx.actorId ?? ownerToVerify;
    ctx.db
      .prepare(
        `UPDATE accounting_periods
         SET status = 'open',
             reopened_at = ?,
             reopened_by = ?,
             reopen_reason = ?
         WHERE id = ?`,
      )
      .run(reopenedAt, actorId, input.reason, periodRow.id);

    // Find any unreversed closing journal entries for this period
    const unreversedClosings = ctx.db
      .prepare(
        `SELECT je.id, je.entry_date, je.reference_type, je.reference_id
         FROM journal_entries je
         WHERE je.branch_id = ?
           AND je.period_id = ?
           AND je.reference_type IN ('period_close', 'period_closing_voucher')
           AND NOT EXISTS (
             SELECT 1 FROM journal_entries rev WHERE rev.reversal_of_entry_id = je.id
           )
         ORDER BY je.created_at ASC, je.rowid ASC`,
      )
      .all(periodRow.branch_id, periodRow.id) as Array<{
      id: string;
      entry_date: string;
      reference_type: string;
      reference_id: string;
    }>;

    const reversalJournalEntryIds: string[] = [];
    const cancelledPcvIds = new Set<string>();

    for (let idx = 0; idx < unreversedClosings.length; idx += 1) {
      const closingJe = unreversedClosings[idx]!;
      const rev = postReversalForJournalEntry(ctx.db, {
        originalJournalEntryId: closingJe.id,
        branchId: periodRow.branch_id,
        periodId: periodRow.id,
        reversalDate: closingJe.entry_date,
        referenceType:
          closingJe.reference_type === 'period_closing_voucher'
            ? 'period_closing_voucher_reversal'
            : 'period_close_reversal',
        referenceId: closingJe.reference_id,
        description: `Period reopen reversal (${String(periodRow.year)}-${String(periodRow.month).padStart(2, '0')}): ${input.reason}`,
        idempotencyKey: ctx.dryRun
          ? `dry_reopen_rev_${ctx.idempotencyKey}_${idx}`
          : `reopen_rev_${ctx.idempotencyKey}_${idx}`,
        createdBy: actorId,
      });
      reversalJournalEntryIds.push(rev.journal_entry_id);

      if (closingJe.reference_type === 'period_closing_voucher') {
        ctx.db
          .prepare(
            `UPDATE period_closing_vouchers
             SET docstatus = 2,
                 reversal_journal_entry_id = ?,
                 cancel_reason = ?,
                 cancelled_by = ?,
                 cancelled_at = ?
             WHERE id = ? AND docstatus = 1`,
          )
          .run(rev.journal_entry_id, input.reason, actorId, reopenedAt, closingJe.reference_id);
        cancelledPcvIds.add(closingJe.reference_id);
      }
    }

    // Also cancel any remaining submitted PCVs covering this month (e.g., zero P&L PCV without JE)
    const targetMonthStart = `${String(periodRow.year)}-${String(periodRow.month).padStart(2, '0')}-01`;
    const coveringPcvs = ctx.db
      .prepare(
        `SELECT id, fiscal_year_id
         FROM period_closing_vouchers
         WHERE branch_id = ?
           AND docstatus = 1
           AND period_start_date <= ?
           AND period_end_date >= ?`,
      )
      .all(periodRow.branch_id, targetMonthEnd, targetMonthStart) as Array<{
      id: string;
      fiscal_year_id: string;
    }>;

    for (const pcv of coveringPcvs) {
      ctx.db
        .prepare(
          `UPDATE period_closing_vouchers
           SET docstatus = 2,
               cancel_reason = ?,
               cancelled_by = ?,
               cancelled_at = ?
           WHERE id = ?`,
        )
        .run(input.reason, actorId, reopenedAt, pcv.id);
      cancelledPcvIds.add(pcv.id);
      ctx.db
        .prepare("UPDATE fiscal_years SET status = 'open' WHERE id = ? AND status = 'closed'")
        .run(pcv.fiscal_year_id);
    }

    const fyId = periodRow.fiscal_year_id ?? ensureFiscalYearForDate(ctx.db, targetMonthStart);
    if (fyId) {
      ctx.db
        .prepare("UPDATE fiscal_years SET status = 'open' WHERE id = ? AND status = 'closed'")
        .run(fyId);
    }

    return {
      period_id: periodRow.id,
      branch_id: periodRow.branch_id,
      year: periodRow.year,
      month: periodRow.month,
      status: 'open',
      reopened_at: reopenedAt,
      reopened_by: actorId,
      reopen_reason: input.reason,
      reversal_journal_entry_ids: reversalJournalEntryIds,
      cancelled_pcv_ids: Array.from(cancelledPcvIds),
    };
  },
});

export const PHASE13_ACCOUNTING_ACTIONS = [
  accountingAccountTreeAction,
  accountingAccountCreateAction,
  accountingCostCenterListAction,
  accountingCostCenterCreateAction,
  accountingExpenseSubmitAction,
  accountingExpenseCancelAction,
  accountingExpenseAmendAction,
  accountingJournalVoucherCreateAction,
  accountingJournalVoucherSubmitAction,
  accountingJournalVoucherCancelAction,
  accountingJournalVoucherAmendAction,
  accountingJournalVoucherListAction,
  accountingPaymentEntryCreateAction,
  accountingPaymentEntrySubmitAction,
  accountingPaymentEntryCancelAction,
  accountingPaymentEntryAmendAction,
  accountingPaymentEntryListAction,
  accountingPartyStatementAction,
  accountingFiscalYearListAction,
  accountingFiscalYearCreateAction,
  accountingPeriodClosingCreateAction,
  accountingPeriodClosingSubmitAction,
  accountingPeriodClosingCancelAction,
  accountingPeriodClosingListAction,
  accountingPeriodReopenAction,
] as const;
