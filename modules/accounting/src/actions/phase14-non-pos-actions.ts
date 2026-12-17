import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertBranchExists,
  assertOwnerOrDelegatedCapability,
  defineAction,
  type ActionTransactionContext,
} from '@nexcore/core';
import { ensureV27Schema } from '@nexcore/database';
import {
  getAccountById,
  parseIsoYearMonth,
  postBalancedJournalEntry,
  resolveDefaultCostCenterId,
  resolveSelectableCashOrCustodyAccount,
  verifyAccountingChartIntegrity,
  type JournalLineInput,
} from '../tax-and-rounding.js';
import {
  assertPeriodOpenForDate,
  postReversalForJournalEntry,
  validateLeafCostCenterOrThrow,
} from './phase13-accounting-actions.js';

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

function nextDocCode(
  db: DatabaseSync,
  tableName: 'backoffice_expenses' | 'supplier_bills' | 'fixed_assets',
  columnName: 'voucher_number' | 'bill_number' | 'asset_code',
  prefix: string,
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
    db.prepare(`SELECT 1 FROM ${tableName} WHERE ${columnName} = ?`).get(candidate) !== undefined
  ) {
    seq += 1;
    candidate = `${prefix}-${ym}-${String(seq).padStart(6, '0')}`;
  }
  return candidate;
}

function amendDocCode(
  db: DatabaseSync,
  tableName: 'backoffice_expenses' | 'supplier_bills',
  columnName: 'voucher_number' | 'bill_number',
  originalNumber: string,
): string {
  const base = originalNumber.replace(/-\d+$/, '');
  let rev = 1;
  let candidate = `${base}-${String(rev)}`;
  while (
    db.prepare(`SELECT 1 FROM ${tableName} WHERE ${columnName} = ?`).get(candidate) !== undefined
  ) {
    rev += 1;
    candidate = `${base}-${String(rev)}`;
  }
  return candidate;
}

function assertExpenseLeafAccount(db: DatabaseSync, accountId: string) {
  const acc = getAccountById(db, accountId);
  if (Number(acc.is_group ?? 0) === 1) {
    throw new Error(`GROUP_ACCOUNT_POSTING_FORBIDDEN: '${acc.code}'`);
  }
  if (acc.account_type !== 'expense') {
    throw new Error(
      `INVALID_EXPENSE_ACCOUNT: account '${acc.code}' (${acc.name}) must have account_type='expense'`,
    );
  }
  return acc;
}

function assertFixedAssetLeafAccount(db: DatabaseSync, accountId: string) {
  const acc = getAccountById(db, accountId);
  if (Number(acc.is_group ?? 0) === 1) {
    throw new Error(`GROUP_ACCOUNT_POSTING_FORBIDDEN: '${acc.code}'`);
  }
  if (acc.account_type !== 'asset') {
    throw new Error(
      `INVALID_FIXED_ASSET_ACCOUNT: account '${acc.code}' must have account_type='asset'`,
    );
  }
  const visited = new Set<string>();
  let parentId = acc.parent_account_id ?? null;
  let underFixedAssets = acc.id === 'acc_1510' || acc.id === 'acc_1520' || acc.id === 'acc_1530' || acc.id === 'acc_1540';
  while (!underFixedAssets && parentId && !visited.has(parentId)) {
    visited.add(parentId);
    if (parentId === 'acc_grp_1500') {
      underFixedAssets = true;
      break;
    }
    const p = db
      .prepare('SELECT parent_account_id FROM accounts WHERE id = ?')
      .get(parentId) as { parent_account_id: string | null } | undefined;
    parentId = p?.parent_account_id ?? null;
  }
  if (!underFixedAssets) {
    throw new Error(
      `INVALID_FIXED_ASSET_ACCOUNT: account '${acc.code}' (${acc.name}) must belong to Fixed Assets (1500)`,
    );
  }
  return acc;
}

// ============================================================
// 1. SHIFT-FREE BACK-OFFICE EXPENSES (backoffice_expenses)
// ============================================================
export interface BackofficeExpenseCreateInput {
  branch_id: string;
  expense_date?: string;
  expense_account_id: string;
  paid_from_account_id: string;
  cost_center_id?: string;
  amount_piasters: number;
  payment_method: string;
  ref_no?: string;
  category_label?: string;
  sub_category_label?: string;
  notes?: string;
  save_as_draft: boolean;
}

export interface BackofficeExpenseRecordOutput {
  backoffice_expense_id: string;
  voucher_number: string;
  branch_id: string;
  expense_date: string;
  expense_account_id: string;
  expense_account_code: string;
  expense_account_name: string;
  paid_from_account_id: string;
  paid_from_account_code: string;
  paid_from_account_name: string;
  cost_center_id: string | null;
  amount_piasters: number;
  payment_method: string;
  ref_no: string | null;
  category_label: string | null;
  sub_category_label: string | null;
  notes: string | null;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  created_at: string;
}

interface BackofficeExpenseDbRow {
  id: string;
  voucher_number: string;
  branch_id: string;
  expense_date: string;
  expense_account_id: string;
  paid_from_account_id: string;
  cost_center_id: string | null;
  amount_piasters: number;
  payment_method: string;
  ref_no: string | null;
  category_label: string | null;
  sub_category_label: string | null;
  notes: string | null;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  created_at: string;
}

function formatBackofficeExpenseRow(
  db: DatabaseSync,
  row: BackofficeExpenseDbRow,
): BackofficeExpenseRecordOutput {
  const expAcc = db
    .prepare('SELECT code, name FROM accounts WHERE id = ?')
    .get(row.expense_account_id) as { code: string; name: string } | undefined;
  const paidAcc = db
    .prepare('SELECT code, name FROM accounts WHERE id = ?')
    .get(row.paid_from_account_id) as { code: string; name: string } | undefined;

  return {
    backoffice_expense_id: row.id,
    voucher_number: row.voucher_number,
    branch_id: row.branch_id,
    expense_date: row.expense_date,
    expense_account_id: row.expense_account_id,
    expense_account_code: expAcc?.code ?? '',
    expense_account_name: expAcc?.name ?? '',
    paid_from_account_id: row.paid_from_account_id,
    paid_from_account_code: paidAcc?.code ?? '',
    paid_from_account_name: paidAcc?.name ?? '',
    cost_center_id: row.cost_center_id,
    amount_piasters: Number(row.amount_piasters),
    payment_method: row.payment_method,
    ref_no: row.ref_no,
    category_label: row.category_label,
    sub_category_label: row.sub_category_label,
    notes: row.notes,
    docstatus: row.docstatus,
    amended_from: row.amended_from,
    journal_entry_id: row.journal_entry_id,
    reversal_journal_entry_id: row.reversal_journal_entry_id,
    created_at: row.created_at,
  };
}

function submitBackofficeExpenseInternal(
  ctx: ActionTransactionContext,
  row: BackofficeExpenseDbRow,
  idempotencySuffix: string,
): string {
  const expAcc = assertExpenseLeafAccount(ctx.db, row.expense_account_id);
  const paidAcc = resolveSelectableCashOrCustodyAccount(ctx.db, row.paid_from_account_id);
  assertPeriodOpenForDate(ctx.db, row.branch_id, row.expense_date);

  const je = postBalancedJournalEntry(ctx.db, {
    branchId: row.branch_id,
    entryDate: row.expense_date,
    description:
      row.notes ??
      `Back-office expense ${row.voucher_number} (${expAcc.name} <- ${paidAcc.name})`,
    referenceType: 'backoffice_expense',
    referenceId: row.id,
    idempotencyKey: ctx.dryRun ? `dry_boe_${idempotencySuffix}` : `boe_${idempotencySuffix}`,
    createdBy: ctx.actorId ?? 'user_owner_default',
    lines: [
      {
        account_id: expAcc.id,
        cost_center_id: row.cost_center_id,
        debit_piasters: Number(row.amount_piasters),
        credit_piasters: 0,
        memo: row.category_label ? `${row.category_label}${row.sub_category_label ? ` / ${row.sub_category_label}` : ''}` : expAcc.name,
      },
      {
        account_id: paidAcc.id,
        cost_center_id: row.cost_center_id,
        debit_piasters: 0,
        credit_piasters: Number(row.amount_piasters),
        memo: `Paid from ${paidAcc.name}`,
      },
    ],
  });

  const submittedAt = new Date().toISOString();
  ctx.db
    .prepare(
      `UPDATE backoffice_expenses
       SET docstatus = 1, journal_entry_id = ?, submitted_at = ?
       WHERE id = ?`,
    )
    .run(je.journal_entry_id, submittedAt, row.id);

  return je.journal_entry_id;
}

export const accountingBackofficeExpenseCreateAction = defineAction<
  BackofficeExpenseCreateInput,
  BackofficeExpenseRecordOutput
>({
  name: 'accounting.backofficeExpense.create',
  module: 'accounting',
  permissionCode: 'accounting.expense.record',
  description:
    'Record a shift-free back-office operational/administrative expense paid from any cash, bank, or custody account (instant submit by default)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'backoffice_expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.backofficeExpense.create');
    const amount = requireInt(obj, 'amount_piasters', 'accounting.backofficeExpense.create');
    if (amount <= 0) {
      throw new Error('accounting.backofficeExpense.create.amount_piasters must be > 0');
    }
    const dateRaw = optionalString(obj, 'expense_date');
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.backofficeExpense.create'),
      expense_date: dateRaw ? parseIsoYearMonth(dateRaw).datePart : undefined,
      expense_account_id: requireString(
        obj,
        'expense_account_id',
        'accounting.backofficeExpense.create',
      ),
      paid_from_account_id: requireString(
        obj,
        'paid_from_account_id',
        'accounting.backofficeExpense.create',
      ),
      cost_center_id: optionalString(obj, 'cost_center_id'),
      amount_piasters: amount,
      payment_method: optionalString(obj, 'payment_method') ?? 'cash',
      ref_no: optionalString(obj, 'ref_no'),
      category_label: optionalString(obj, 'category_label'),
      sub_category_label: optionalString(obj, 'sub_category_label'),
      notes: optionalString(obj, 'notes'),
      save_as_draft: optionalBoolean(obj, 'save_as_draft'),
    };
  },
  getEntityId(_input, output) {
    return output.backoffice_expense_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    verifyAccountingChartIntegrity(ctx.db);
    assertBranchExists(ctx.db, input.branch_id);
    assertExpenseLeafAccount(ctx.db, input.expense_account_id);
    resolveSelectableCashOrCustodyAccount(ctx.db, input.paid_from_account_id);

    const resolvedCc = input.cost_center_id
      ? validateLeafCostCenterOrThrow(ctx.db, input.cost_center_id)
      : resolveDefaultCostCenterId(ctx.db, input.branch_id);
    const expenseDate = input.expense_date ?? todayIsoDate();
    const id = `boe_${crypto.randomUUID()}`;
    const voucherNumber = nextDocCode(
      ctx.db,
      'backoffice_expenses',
      'voucher_number',
      'BOE',
      expenseDate,
    );
    const createdAt = new Date().toISOString();
    const actorId = ctx.actorId ?? 'user_owner_default';

    ctx.db
      .prepare(
        `INSERT INTO backoffice_expenses (
          id, voucher_number, branch_id, expense_date, expense_account_id,
          paid_from_account_id, cost_center_id, amount_piasters, payment_method,
          ref_no, category_label, sub_category_label, notes,
          docstatus, amended_from, journal_entry_id, reversal_journal_entry_id,
          idempotency_key, created_by, created_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        voucherNumber,
        input.branch_id,
        expenseDate,
        input.expense_account_id,
        input.paid_from_account_id,
        resolvedCc,
        input.amount_piasters,
        input.payment_method,
        input.ref_no ?? null,
        input.category_label ?? null,
        input.sub_category_label ?? null,
        input.notes ?? null,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        actorId,
        createdAt,
      );

    const inserted = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(id) as unknown as BackofficeExpenseDbRow;

    if (!input.save_as_draft) {
      submitBackofficeExpenseInternal(ctx, inserted, ctx.idempotencyKey);
    }

    const finalRow = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(id) as unknown as BackofficeExpenseDbRow;
    return formatBackofficeExpenseRow(ctx.db, finalRow);
  },
});

export const accountingBackofficeExpenseSubmitAction = defineAction<
  { backoffice_expense_id: string },
  BackofficeExpenseRecordOutput
>({
  name: 'accounting.backofficeExpense.submit',
  module: 'accounting',
  permissionCode: 'accounting.expense.record',
  description: 'Submit a Draft Back-Office Expense (docstatus = 0 -> 1)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'backoffice_expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.backofficeExpense.submit');
    return {
      backoffice_expense_id: requireString(
        obj,
        'backoffice_expense_id',
        'accounting.backofficeExpense.submit',
      ),
    };
  },
  getEntityId(input) {
    return input.backoffice_expense_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const row = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(input.backoffice_expense_id) as unknown as BackofficeExpenseDbRow | undefined;
    if (!row) {
      throw new Error(`BACKOFFICE_EXPENSE_NOT_FOUND: '${input.backoffice_expense_id}'`);
    }
    if (ctx.branchId && row.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: backoffice expense '${row.id}' belongs to '${row.branch_id}', not '${ctx.branchId}'`,
      );
    }
    if (row.docstatus !== 0) {
      throw new Error(
        `BACKOFFICE_EXPENSE_NOT_DRAFT: '${row.voucher_number}' has docstatus=${String(row.docstatus)}`,
      );
    }
    submitBackofficeExpenseInternal(ctx, row, ctx.idempotencyKey);
    const updated = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(row.id) as unknown as BackofficeExpenseDbRow;
    return formatBackofficeExpenseRow(ctx.db, updated);
  },
});

export const accountingBackofficeExpenseCancelAction = defineAction<
  { backoffice_expense_id: string; cancel_reason: string; reversal_date?: string },
  BackofficeExpenseRecordOutput
>({
  name: 'accounting.backofficeExpense.cancel',
  module: 'accounting',
  permissionCode: 'accounting.expense.record',
  description: 'Cancel a submitted Back-Office Expense (docstatus = 1 -> 2) via immutable GL reversal',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'backoffice_expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.backofficeExpense.cancel');
    const revDate = optionalString(obj, 'reversal_date');
    return {
      backoffice_expense_id: requireString(
        obj,
        'backoffice_expense_id',
        'accounting.backofficeExpense.cancel',
      ),
      cancel_reason: requireString(obj, 'cancel_reason', 'accounting.backofficeExpense.cancel'),
      reversal_date: revDate ? parseIsoYearMonth(revDate).datePart : undefined,
    };
  },
  getEntityId(input) {
    return input.backoffice_expense_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'accounting.backofficeExpense.cancel');
    const row = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(input.backoffice_expense_id) as unknown as BackofficeExpenseDbRow | undefined;
    if (!row) {
      throw new Error(`BACKOFFICE_EXPENSE_NOT_FOUND: '${input.backoffice_expense_id}'`);
    }
    if (ctx.branchId && row.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: backoffice expense '${row.id}' belongs to '${row.branch_id}', not '${ctx.branchId}'`,
      );
    }
    if (row.docstatus !== 1 || !row.journal_entry_id) {
      throw new Error(
        `BACKOFFICE_EXPENSE_NOT_SUBMITTED: '${row.voucher_number}' has docstatus=${String(row.docstatus)}`,
      );
    }

    const actorId = ctx.actorId ?? 'user_owner_default';
    const reversal = postReversalForJournalEntry(ctx.db, {
      originalJournalEntryId: row.journal_entry_id,
      branchId: row.branch_id,
      reversalDate: input.reversal_date,
      referenceType: 'backoffice_expense_reversal',
      referenceId: row.id,
      description: `Cancel Back-Office Expense ${row.voucher_number}: ${input.cancel_reason}`,
      idempotencyKey: ctx.dryRun
        ? `dry_boe_rev_${ctx.idempotencyKey}`
        : `boe_rev_${ctx.idempotencyKey}`,
      createdBy: actorId,
    });

    const cancelledAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE backoffice_expenses
         SET docstatus = 2, reversal_journal_entry_id = ?, cancel_reason = ?, cancelled_by = ?, cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversal.journal_entry_id, input.cancel_reason, actorId, cancelledAt, row.id);

    const updated = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(row.id) as unknown as BackofficeExpenseDbRow;
    return formatBackofficeExpenseRow(ctx.db, updated);
  },
});

export const accountingBackofficeExpenseAmendAction = defineAction<
  {
    backoffice_expense_id: string;
    amount_piasters?: number;
    expense_date?: string;
    expense_account_id?: string;
    paid_from_account_id?: string;
    notes?: string;
  },
  BackofficeExpenseRecordOutput
>({
  name: 'accounting.backofficeExpense.amend',
  module: 'accounting',
  permissionCode: 'accounting.expense.record',
  description: 'Amend a cancelled Back-Office Expense (docstatus = 2) into a new Draft',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'backoffice_expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.backofficeExpense.amend');
    const amount = optionalInt(obj, 'amount_piasters');
    if (amount !== undefined && amount <= 0) {
      throw new Error('accounting.backofficeExpense.amend.amount_piasters must be > 0');
    }
    const dateRaw = optionalString(obj, 'expense_date');
    return {
      backoffice_expense_id: requireString(
        obj,
        'backoffice_expense_id',
        'accounting.backofficeExpense.amend',
      ),
      amount_piasters: amount,
      expense_date: dateRaw ? parseIsoYearMonth(dateRaw).datePart : undefined,
      expense_account_id: optionalString(obj, 'expense_account_id'),
      paid_from_account_id: optionalString(obj, 'paid_from_account_id'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.backoffice_expense_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'accounting.backofficeExpense.amend');
    const orig = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(input.backoffice_expense_id) as unknown as BackofficeExpenseDbRow | undefined;
    if (!orig) {
      throw new Error(`BACKOFFICE_EXPENSE_NOT_FOUND: '${input.backoffice_expense_id}'`);
    }
    if (ctx.branchId && orig.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: backoffice expense '${orig.id}' belongs to '${orig.branch_id}', not '${ctx.branchId}'`,
      );
    }
    if (orig.docstatus !== 2) {
      throw new Error(
        `BACKOFFICE_EXPENSE_NOT_CANCELLED: '${orig.voucher_number}' has docstatus=${String(orig.docstatus)}`,
      );
    }

    const nextExpAcc = input.expense_account_id ?? orig.expense_account_id;
    const nextPaidAcc = input.paid_from_account_id ?? orig.paid_from_account_id;
    assertExpenseLeafAccount(ctx.db, nextExpAcc);
    resolveSelectableCashOrCustodyAccount(ctx.db, nextPaidAcc);

    const newId = `boe_${crypto.randomUUID()}`;
    const voucherNumber = amendDocCode(
      ctx.db,
      'backoffice_expenses',
      'voucher_number',
      orig.voucher_number,
    );
    const createdAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO backoffice_expenses (
          id, voucher_number, branch_id, expense_date, expense_account_id,
          paid_from_account_id, cost_center_id, amount_piasters, payment_method,
          ref_no, category_label, sub_category_label, notes,
          docstatus, amended_from, journal_entry_id, reversal_journal_entry_id,
          idempotency_key, created_by, created_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?, ?, NULL)`,
      )
      .run(
        newId,
        voucherNumber,
        orig.branch_id,
        input.expense_date ?? orig.expense_date,
        nextExpAcc,
        nextPaidAcc,
        orig.cost_center_id,
        input.amount_piasters ?? orig.amount_piasters,
        orig.payment_method,
        orig.ref_no,
        orig.category_label,
        orig.sub_category_label,
        input.notes !== undefined ? input.notes : orig.notes,
        orig.id,
        ctx.dryRun ? `dry_boe_amend_${ctx.idempotencyKey}` : `boe_amend_${ctx.idempotencyKey}`,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    const created = ctx.db
      .prepare('SELECT * FROM backoffice_expenses WHERE id = ?')
      .get(newId) as unknown as BackofficeExpenseDbRow;
    return formatBackofficeExpenseRow(ctx.db, created);
  },
});

export const accountingBackofficeExpenseListAction = defineAction<
  { branch_id?: string; docstatus?: 0 | 1 | 2; limit: number },
  { backoffice_expenses: BackofficeExpenseRecordOutput[] }
>({
  name: 'accounting.backofficeExpense.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List shift-free Back-Office Expenses',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'backoffice_expense',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.backofficeExpense.list');
    const ds = optionalInt(obj, 'docstatus');
    if (ds !== undefined && ds !== 0 && ds !== 1 && ds !== 2) {
      throw new Error('docstatus must be 0, 1, or 2');
    }
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      docstatus: ds,
      limit: Math.max(1, Math.min(500, optionalInt(obj, 'limit') ?? 100)),
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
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
        `SELECT * FROM backoffice_expenses
         ${whereSql}
         ORDER BY expense_date DESC, created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params, input.limit) as unknown as BackofficeExpenseDbRow[];
    return {
      backoffice_expenses: rows.map((r) => formatBackofficeExpenseRow(ctx.db, r)),
    };
  },
});

// ============================================================
// 2. NON-STOCK SUPPLIER BILLS & FIXED ASSETS (supplier_bills, fixed_assets)
// ============================================================
export interface SupplierBillLineInput {
  line_kind: 'service_expense' | 'fixed_asset';
  target_account_id: string;
  description: string;
  quantity: number;
  unit_price_piasters: number;
  line_vat_piasters: number;
  asset_name?: string;
}

export interface SupplierBillCreateInput {
  branch_id: string;
  supplier_id: string;
  supplier_invoice_no?: string;
  bill_date?: string;
  due_date?: string;
  cost_center_id?: string;
  notes?: string;
  save_as_draft: boolean;
  lines: SupplierBillLineInput[];
}

export interface SupplierBillRecordOutput {
  supplier_bill_id: string;
  bill_number: string;
  branch_id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_invoice_no: string | null;
  bill_date: string;
  due_date: string | null;
  subtotal_piasters: number;
  vat_piasters: number;
  total_piasters: number;
  paid_amount_piasters: number;
  remaining_piasters: number;
  status: 'draft' | 'posted' | 'partially_paid' | 'paid' | 'cancelled';
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  cost_center_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  notes: string | null;
  lines: Array<
    SupplierBillLineInput & {
      id: string;
      line_net_piasters: number;
      line_total_piasters: number;
      account_code: string;
      account_name: string;
    }
  >;
}

interface SupplierBillDbRow {
  id: string;
  bill_number: string;
  branch_id: string;
  supplier_id: string;
  supplier_invoice_no: string | null;
  bill_date: string;
  due_date: string | null;
  subtotal_piasters: number;
  vat_piasters: number;
  total_piasters: number;
  paid_amount_piasters: number;
  status: 'draft' | 'posted' | 'partially_paid' | 'paid' | 'cancelled';
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  cost_center_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  notes: string | null;
}

interface SupplierBillLineDbRow {
  id: string;
  supplier_bill_id: string;
  line_kind: 'service_expense' | 'fixed_asset';
  target_account_id: string;
  description: string;
  quantity: number;
  unit_price_piasters: number;
  line_net_piasters: number;
  line_vat_piasters: number;
  line_total_piasters: number;
  asset_name: string | null;
}

function parseSupplierBillLines(raw: unknown, actionName: string): SupplierBillLineInput[] {
  const arr = parseArrayInput(raw, 'lines', actionName);
  if (arr.length === 0) {
    throw new Error(`${actionName}.lines requires at least 1 line`);
  }
  return arr.map((item, idx) => {
    const rec = asRecord(item, `${actionName}.lines[${idx}]`);
    const kind = requireString(rec, 'line_kind', `${actionName}.lines[${idx}]`);
    if (kind !== 'service_expense' && kind !== 'fixed_asset') {
      throw new Error(`INVALID_BILL_LINE_KIND: '${kind}'`);
    }
    const qty = optionalInt(rec, 'quantity') ?? 1;
    if (qty <= 0) {
      throw new Error(`${actionName}.lines[${idx}].quantity must be > 0`);
    }
    const unitPrice = requireInt(rec, 'unit_price_piasters', `${actionName}.lines[${idx}]`);
    if (unitPrice < 0) {
      throw new Error(`${actionName}.lines[${idx}].unit_price_piasters must be >= 0`);
    }
    const vat = optionalInt(rec, 'line_vat_piasters') ?? 0;
    if (vat < 0) {
      throw new Error(`${actionName}.lines[${idx}].line_vat_piasters must be >= 0`);
    }
    const desc = requireString(rec, 'description', `${actionName}.lines[${idx}]`);
    return {
      line_kind: kind,
      target_account_id: requireString(rec, 'target_account_id', `${actionName}.lines[${idx}]`),
      description: desc,
      quantity: qty,
      unit_price_piasters: unitPrice,
      line_vat_piasters: vat,
      asset_name: optionalString(rec, 'asset_name') ?? (kind === 'fixed_asset' ? desc : undefined),
    };
  });
}

function formatSupplierBillRow(db: DatabaseSync, bill: SupplierBillDbRow): SupplierBillRecordOutput {
  const sup = db
    .prepare('SELECT name FROM suppliers WHERE id = ?')
    .get(bill.supplier_id) as { name: string } | undefined;
  const lineRows = db
    .prepare(
      `SELECT l.*, a.code AS account_code, a.name AS account_name
       FROM supplier_bill_lines l
       JOIN accounts a ON a.id = l.target_account_id
       WHERE l.supplier_bill_id = ?
       ORDER BY l.rowid ASC`,
    )
    .all(bill.id) as unknown as Array<
    SupplierBillLineDbRow & { account_code: string; account_name: string }
  >;

  const total = Number(bill.total_piasters);
  const paid = Number(bill.paid_amount_piasters);
  return {
    supplier_bill_id: bill.id,
    bill_number: bill.bill_number,
    branch_id: bill.branch_id,
    supplier_id: bill.supplier_id,
    supplier_name: sup?.name ?? bill.supplier_id,
    supplier_invoice_no: bill.supplier_invoice_no,
    bill_date: bill.bill_date,
    due_date: bill.due_date,
    subtotal_piasters: Number(bill.subtotal_piasters),
    vat_piasters: Number(bill.vat_piasters),
    total_piasters: total,
    paid_amount_piasters: paid,
    remaining_piasters: Math.max(0, total - paid),
    status: bill.status,
    docstatus: bill.docstatus,
    amended_from: bill.amended_from,
    cost_center_id: bill.cost_center_id,
    journal_entry_id: bill.journal_entry_id,
    reversal_journal_entry_id: bill.reversal_journal_entry_id,
    notes: bill.notes,
    lines: lineRows.map((l) => ({
      id: l.id,
      line_kind: l.line_kind,
      target_account_id: l.target_account_id,
      description: l.description,
      quantity: Number(l.quantity),
      unit_price_piasters: Number(l.unit_price_piasters),
      line_net_piasters: Number(l.line_net_piasters),
      line_vat_piasters: Number(l.line_vat_piasters),
      line_total_piasters: Number(l.line_total_piasters),
      asset_name: l.asset_name ?? undefined,
      account_code: l.account_code,
      account_name: l.account_name,
    })),
  };
}

function submitSupplierBillInternal(
  ctx: ActionTransactionContext,
  bill: SupplierBillDbRow,
  idempotencySuffix: string,
): string {
  const sup = ctx.db
    .prepare('SELECT id, name, is_active FROM suppliers WHERE id = ?')
    .get(bill.supplier_id) as { id: string; name: string; is_active: number } | undefined;
  if (!sup || sup.is_active !== 1) {
    throw new Error(`SUPPLIER_NOT_FOUND_OR_INACTIVE: '${bill.supplier_id}'`);
  }
  assertPeriodOpenForDate(ctx.db, bill.branch_id, bill.bill_date);

  const lines = ctx.db
    .prepare('SELECT * FROM supplier_bill_lines WHERE supplier_bill_id = ? ORDER BY rowid ASC')
    .all(bill.id) as unknown as SupplierBillLineDbRow[];
  if (lines.length === 0) {
    throw new Error(`SUPPLIER_BILL_NO_LINES: '${bill.bill_number}'`);
  }

  const glLines: JournalLineInput[] = [];
  let totalVat = 0;

  for (const line of lines) {
    if (line.line_kind === 'service_expense') {
      assertExpenseLeafAccount(ctx.db, line.target_account_id);
    } else {
      assertFixedAssetLeafAccount(ctx.db, line.target_account_id);
    }
    if (Number(line.line_net_piasters) > 0) {
      glLines.push({
        account_id: line.target_account_id,
        cost_center_id: bill.cost_center_id,
        debit_piasters: Number(line.line_net_piasters),
        credit_piasters: 0,
        memo: `${bill.bill_number}: ${line.description}`,
      });
    }
    totalVat += Number(line.line_vat_piasters);
  }

  if (totalVat > 0) {
    glLines.push({
      system_role: 'vat_input_receivable',
      cost_center_id: bill.cost_center_id,
      subledger_entity_type: 'tax_authority',
      debit_piasters: totalVat,
      credit_piasters: 0,
      memo: `VAT input on ${bill.bill_number}`,
    });
  }

  if (Number(bill.total_piasters) <= 0 || glLines.length === 0) {
    throw new Error(`SUPPLIER_BILL_ZERO_TOTAL: '${bill.bill_number}'`);
  }

  glLines.push({
    system_role: 'supplier_payable',
    cost_center_id: bill.cost_center_id,
    subledger_entity_type: 'supplier',
    subledger_entity_id: bill.supplier_id,
    debit_piasters: 0,
    credit_piasters: Number(bill.total_piasters),
    memo: `Supplier bill ${bill.bill_number} (${sup.name})`,
  });

  const je = postBalancedJournalEntry(ctx.db, {
    branchId: bill.branch_id,
    entryDate: bill.bill_date,
    description: `Supplier Bill ${bill.bill_number} — ${sup.name}${bill.notes ? `: ${bill.notes}` : ''}`,
    referenceType: 'supplier_bill',
    referenceId: bill.id,
    idempotencyKey: ctx.dryRun ? `dry_sb_${idempotencySuffix}` : `sb_${idempotencySuffix}`,
    createdBy: ctx.actorId ?? 'user_owner_default',
    lines: glLines,
  });

  const nowIso = new Date().toISOString();
  const actorId = ctx.actorId ?? 'user_owner_default';
  const insertAsset = ctx.db.prepare(
    `INSERT INTO fixed_assets (
      id, asset_code, branch_id, name, asset_account_id, acquisition_date,
      acquisition_cost_piasters, source_type, source_id, supplier_id,
      journal_entry_id, status, notes, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'supplier_bill', ?, ?, ?, 'active', ?, ?, ?)`,
  );

  for (const line of lines) {
    if (line.line_kind === 'fixed_asset' && Number(line.line_net_piasters) > 0) {
      const assetCode = nextDocCode(ctx.db, 'fixed_assets', 'asset_code', 'FA', bill.bill_date);
      insertAsset.run(
        `fa_${crypto.randomUUID()}`,
        assetCode,
        bill.branch_id,
        line.asset_name ?? line.description,
        line.target_account_id,
        bill.bill_date,
        Number(line.line_net_piasters),
        bill.id,
        bill.supplier_id,
        je.journal_entry_id,
        `From ${bill.bill_number}`,
        actorId,
        nowIso,
      );
    }
  }

  ctx.db
    .prepare(
      `UPDATE supplier_bills
       SET docstatus = 1, status = 'posted', journal_entry_id = ?, submitted_at = ?
       WHERE id = ?`,
    )
    .run(je.journal_entry_id, nowIso, bill.id);

  return je.journal_entry_id;
}

export const accountingSupplierBillCreateAction = defineAction<
  SupplierBillCreateInput,
  SupplierBillRecordOutput
>({
  name: 'accounting.supplierBill.create',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Create a non-stock supplier bill in NexBooks for services, contracting, or fixed assets crediting 2010 supplier_payable (works even when NexStock is disabled)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'supplier_bill',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.supplierBill.create');
    const billDateRaw = optionalString(obj, 'bill_date');
    const dueDateRaw = optionalString(obj, 'due_date');
    const lines = parseSupplierBillLines(obj['lines'], 'accounting.supplierBill.create');
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.supplierBill.create'),
      supplier_id: requireString(obj, 'supplier_id', 'accounting.supplierBill.create'),
      supplier_invoice_no: optionalString(obj, 'supplier_invoice_no'),
      bill_date: billDateRaw ? parseIsoYearMonth(billDateRaw).datePart : undefined,
      due_date: dueDateRaw ? parseIsoYearMonth(dueDateRaw).datePart : undefined,
      cost_center_id: optionalString(obj, 'cost_center_id'),
      notes: optionalString(obj, 'notes'),
      save_as_draft: optionalBoolean(obj, 'save_as_draft'),
      lines,
    };
  },
  getEntityId(_input, output) {
    return output.supplier_bill_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    verifyAccountingChartIntegrity(ctx.db);
    assertBranchExists(ctx.db, input.branch_id);

    const sup = ctx.db
      .prepare('SELECT id, is_active FROM suppliers WHERE id = ?')
      .get(input.supplier_id) as { id: string; is_active: number } | undefined;
    if (!sup || sup.is_active !== 1) {
      throw new Error(`SUPPLIER_NOT_FOUND_OR_INACTIVE: '${input.supplier_id}'`);
    }

    if (input.supplier_invoice_no) {
      const dup = ctx.db
        .prepare(
          `SELECT id FROM supplier_bills
           WHERE supplier_id = ? AND supplier_invoice_no = ? AND docstatus <> 2`,
        )
        .get(input.supplier_id, input.supplier_invoice_no) as { id: string } | undefined;
      if (dup) {
        throw new Error(
          `DUPLICATE_SUPPLIER_INVOICE: invoice '${input.supplier_invoice_no}' already exists for this supplier`,
        );
      }
    }

    let subtotal = 0;
    let vatTotal = 0;
    const computedLines = input.lines.map((line) => {
      if (line.line_kind === 'service_expense') {
        assertExpenseLeafAccount(ctx.db, line.target_account_id);
      } else {
        assertFixedAssetLeafAccount(ctx.db, line.target_account_id);
      }
      const lineNet = line.quantity * line.unit_price_piasters;
      const lineTotal = lineNet + line.line_vat_piasters;
      subtotal += lineNet;
      vatTotal += line.line_vat_piasters;
      return {
        ...line,
        lineNet,
        lineTotal,
      };
    });

    const total = subtotal + vatTotal;
    if (total <= 0) {
      throw new Error('SUPPLIER_BILL_ZERO_TOTAL: total must be > 0');
    }

    const resolvedCc = input.cost_center_id
      ? validateLeafCostCenterOrThrow(ctx.db, input.cost_center_id)
      : resolveDefaultCostCenterId(ctx.db, input.branch_id);
    const billDate = input.bill_date ?? todayIsoDate();
    const billId = `sb_${crypto.randomUUID()}`;
    const billNumber = nextDocCode(ctx.db, 'supplier_bills', 'bill_number', 'SB', billDate);
    const createdAt = new Date().toISOString();
    const actorId = ctx.actorId ?? 'user_owner_default';

    ctx.db
      .prepare(
        `INSERT INTO supplier_bills (
          id, bill_number, branch_id, supplier_id, supplier_invoice_no,
          bill_date, due_date, subtotal_piasters, vat_piasters, total_piasters,
          paid_amount_piasters, status, docstatus, amended_from, cost_center_id,
          journal_entry_id, reversal_journal_entry_id, notes,
          idempotency_key, created_by, created_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', 0, NULL, ?, NULL, NULL, ?, ?, ?, ?, NULL)`,
      )
      .run(
        billId,
        billNumber,
        input.branch_id,
        input.supplier_id,
        input.supplier_invoice_no ?? null,
        billDate,
        input.due_date ?? null,
        subtotal,
        vatTotal,
        total,
        resolvedCc,
        input.notes ?? null,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        actorId,
        createdAt,
      );

    const insertLine = ctx.db.prepare(
      `INSERT INTO supplier_bill_lines (
        id, supplier_bill_id, line_kind, target_account_id, description,
        quantity, unit_price_piasters, line_net_piasters, line_vat_piasters,
        line_total_piasters, asset_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of computedLines) {
      insertLine.run(
        `sbl_${crypto.randomUUID()}`,
        billId,
        l.line_kind,
        l.target_account_id,
        l.description,
        l.quantity,
        l.unit_price_piasters,
        l.lineNet,
        l.line_vat_piasters,
        l.lineTotal,
        l.asset_name ?? null,
      );
    }

    const billRow = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(billId) as unknown as SupplierBillDbRow;

    if (!input.save_as_draft) {
      submitSupplierBillInternal(ctx, billRow, ctx.idempotencyKey);
    }

    const finalBill = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(billId) as unknown as SupplierBillDbRow;
    return formatSupplierBillRow(ctx.db, finalBill);
  },
});

export const accountingSupplierBillSubmitAction = defineAction<
  { supplier_bill_id: string },
  SupplierBillRecordOutput
>({
  name: 'accounting.supplierBill.submit',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description: 'Submit a Draft Supplier Bill (docstatus = 0 -> 1)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'supplier_bill',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.supplierBill.submit');
    return {
      supplier_bill_id: requireString(obj, 'supplier_bill_id', 'accounting.supplierBill.submit'),
    };
  },
  getEntityId(input) {
    return input.supplier_bill_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const bill = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(input.supplier_bill_id) as unknown as SupplierBillDbRow | undefined;
    if (!bill) {
      throw new Error(`SUPPLIER_BILL_NOT_FOUND: '${input.supplier_bill_id}'`);
    }
    if (ctx.branchId && bill.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: supplier bill '${bill.id}' belongs to '${bill.branch_id}', not '${ctx.branchId}'`,
      );
    }
    if (bill.docstatus !== 0) {
      throw new Error(
        `SUPPLIER_BILL_NOT_DRAFT: '${bill.bill_number}' has docstatus=${String(bill.docstatus)}`,
      );
    }
    submitSupplierBillInternal(ctx, bill, ctx.idempotencyKey);
    const updated = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(bill.id) as unknown as SupplierBillDbRow;
    return formatSupplierBillRow(ctx.db, updated);
  },
});

export const accountingSupplierBillCancelAction = defineAction<
  { supplier_bill_id: string; cancel_reason: string; reversal_date?: string },
  SupplierBillRecordOutput
>({
  name: 'accounting.supplierBill.cancel',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description: 'Cancel a submitted unpaid Supplier Bill (docstatus = 1 -> 2) with immutable GL reversal',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'supplier_bill',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.supplierBill.cancel');
    const revDate = optionalString(obj, 'reversal_date');
    return {
      supplier_bill_id: requireString(obj, 'supplier_bill_id', 'accounting.supplierBill.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'accounting.supplierBill.cancel'),
      reversal_date: revDate ? parseIsoYearMonth(revDate).datePart : undefined,
    };
  },
  getEntityId(input) {
    return input.supplier_bill_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'accounting.supplierBill.cancel');
    const bill = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(input.supplier_bill_id) as unknown as SupplierBillDbRow | undefined;
    if (!bill) {
      throw new Error(`SUPPLIER_BILL_NOT_FOUND: '${input.supplier_bill_id}'`);
    }
    if (ctx.branchId && bill.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: supplier bill '${bill.id}' belongs to '${bill.branch_id}', not '${ctx.branchId}'`,
      );
    }
    if (bill.docstatus !== 1 || !bill.journal_entry_id) {
      throw new Error(
        `SUPPLIER_BILL_NOT_SUBMITTED: '${bill.bill_number}' has docstatus=${String(bill.docstatus)}`,
      );
    }
    if (Number(bill.paid_amount_piasters) > 0) {
      throw new Error(
        `SUPPLIER_BILL_HAS_PAYMENTS: cancel linked payment entries before cancelling '${bill.bill_number}'`,
      );
    }

    const actorId = ctx.actorId ?? 'user_owner_default';
    const reversal = postReversalForJournalEntry(ctx.db, {
      originalJournalEntryId: bill.journal_entry_id,
      branchId: bill.branch_id,
      reversalDate: input.reversal_date,
      referenceType: 'supplier_bill_reversal',
      referenceId: bill.id,
      description: `Cancel Supplier Bill ${bill.bill_number}: ${input.cancel_reason}`,
      idempotencyKey: ctx.dryRun
        ? `dry_sb_rev_${ctx.idempotencyKey}`
        : `sb_rev_${ctx.idempotencyKey}`,
      createdBy: actorId,
    });

    const cancelledAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE supplier_bills
         SET docstatus = 2, status = 'cancelled', reversal_journal_entry_id = ?,
             cancel_reason = ?, cancelled_by = ?, cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversal.journal_entry_id, input.cancel_reason, actorId, cancelledAt, bill.id);

    ctx.db
      .prepare(
        `UPDATE fixed_assets
         SET status = 'cancelled'
         WHERE source_type = 'supplier_bill' AND source_id = ?`,
      )
      .run(bill.id);

    const updated = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(bill.id) as unknown as SupplierBillDbRow;
    return formatSupplierBillRow(ctx.db, updated);
  },
});

export const accountingSupplierBillAmendAction = defineAction<
  { supplier_bill_id: string; bill_date?: string; notes?: string; lines?: SupplierBillLineInput[] },
  SupplierBillRecordOutput
>({
  name: 'accounting.supplierBill.amend',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description: 'Amend a cancelled Supplier Bill (docstatus = 2) into a new Draft',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'supplier_bill',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.supplierBill.amend');
    const billDateRaw = optionalString(obj, 'bill_date');
    const lines =
      obj['lines'] !== undefined
        ? parseSupplierBillLines(obj['lines'], 'accounting.supplierBill.amend')
        : undefined;
    return {
      supplier_bill_id: requireString(obj, 'supplier_bill_id', 'accounting.supplierBill.amend'),
      bill_date: billDateRaw ? parseIsoYearMonth(billDateRaw).datePart : undefined,
      notes: optionalString(obj, 'notes'),
      lines,
    };
  },
  getEntityId(_input, output) {
    return output.supplier_bill_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'accounting.supplierBill.amend');
    const orig = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(input.supplier_bill_id) as unknown as SupplierBillDbRow | undefined;
    if (!orig) {
      throw new Error(`SUPPLIER_BILL_NOT_FOUND: '${input.supplier_bill_id}'`);
    }
    if (ctx.branchId && orig.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: supplier bill '${orig.id}' belongs to '${orig.branch_id}', not '${ctx.branchId}'`,
      );
    }
    if (orig.docstatus !== 2) {
      throw new Error(
        `SUPPLIER_BILL_NOT_CANCELLED: '${orig.bill_number}' has docstatus=${String(orig.docstatus)}`,
      );
    }

    const origLines = ctx.db
      .prepare('SELECT * FROM supplier_bill_lines WHERE supplier_bill_id = ? ORDER BY rowid ASC')
      .all(orig.id) as unknown as SupplierBillLineDbRow[];
    const nextLinesInput: SupplierBillLineInput[] =
      input.lines ??
      origLines.map((l) => ({
        line_kind: l.line_kind,
        target_account_id: l.target_account_id,
        description: l.description,
        quantity: Number(l.quantity),
        unit_price_piasters: Number(l.unit_price_piasters),
        line_vat_piasters: Number(l.line_vat_piasters),
        asset_name: l.asset_name ?? undefined,
      }));

    let subtotal = 0;
    let vatTotal = 0;
    const computedLines = nextLinesInput.map((l) => {
      if (l.line_kind === 'service_expense') {
        assertExpenseLeafAccount(ctx.db, l.target_account_id);
      } else {
        assertFixedAssetLeafAccount(ctx.db, l.target_account_id);
      }
      const lineNet = l.quantity * l.unit_price_piasters;
      const lineTotal = lineNet + l.line_vat_piasters;
      subtotal += lineNet;
      vatTotal += l.line_vat_piasters;
      return { ...l, lineNet, lineTotal };
    });

    const newId = `sb_${crypto.randomUUID()}`;
    const billNumber = amendDocCode(ctx.db, 'supplier_bills', 'bill_number', orig.bill_number);
    const createdAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO supplier_bills (
          id, bill_number, branch_id, supplier_id, supplier_invoice_no,
          bill_date, due_date, subtotal_piasters, vat_piasters, total_piasters,
          paid_amount_piasters, status, docstatus, amended_from, cost_center_id,
          journal_entry_id, reversal_journal_entry_id, notes,
          idempotency_key, created_by, created_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', 0, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL)`,
      )
      .run(
        newId,
        billNumber,
        orig.branch_id,
        orig.supplier_id,
        null,
        input.bill_date ?? orig.bill_date,
        orig.due_date,
        subtotal,
        vatTotal,
        subtotal + vatTotal,
        orig.id,
        orig.cost_center_id,
        input.notes !== undefined ? input.notes : orig.notes,
        ctx.dryRun ? `dry_sb_amend_${ctx.idempotencyKey}` : `sb_amend_${ctx.idempotencyKey}`,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    const insertLine = ctx.db.prepare(
      `INSERT INTO supplier_bill_lines (
        id, supplier_bill_id, line_kind, target_account_id, description,
        quantity, unit_price_piasters, line_net_piasters, line_vat_piasters,
        line_total_piasters, asset_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of computedLines) {
      insertLine.run(
        `sbl_${crypto.randomUUID()}`,
        newId,
        l.line_kind,
        l.target_account_id,
        l.description,
        l.quantity,
        l.unit_price_piasters,
        l.lineNet,
        l.line_vat_piasters,
        l.lineTotal,
        l.asset_name ?? null,
      );
    }

    const created = ctx.db
      .prepare('SELECT * FROM supplier_bills WHERE id = ?')
      .get(newId) as unknown as SupplierBillDbRow;
    return formatSupplierBillRow(ctx.db, created);
  },
});

export const accountingSupplierBillListAction = defineAction<
  { branch_id?: string; supplier_id?: string; docstatus?: 0 | 1 | 2; limit: number },
  { supplier_bills: SupplierBillRecordOutput[] }
>({
  name: 'accounting.supplierBill.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List non-stock Supplier Bills (services, contracting, fixed assets)',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'supplier_bill',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.supplierBill.list');
    const ds = optionalInt(obj, 'docstatus');
    if (ds !== undefined && ds !== 0 && ds !== 1 && ds !== 2) {
      throw new Error('docstatus must be 0, 1, or 2');
    }
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      supplier_id: optionalString(obj, 'supplier_id'),
      docstatus: ds,
      limit: Math.max(1, Math.min(500, optionalInt(obj, 'limit') ?? 100)),
    };
  },
  getEntityId(input) {
    return input.supplier_id ?? input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.supplier_id) {
      clauses.push('supplier_id = ?');
      params.push(input.supplier_id);
    }
    if (input.docstatus !== undefined) {
      clauses.push('docstatus = ?');
      params.push(input.docstatus);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT * FROM supplier_bills
         ${whereSql}
         ORDER BY bill_date DESC, created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params, input.limit) as unknown as SupplierBillDbRow[];
    return {
      supplier_bills: rows.map((r) => formatSupplierBillRow(ctx.db, r)),
    };
  },
});

// ============================================================
// 3. FIXED ASSETS REGISTER (fixed_assets)
// ============================================================
export interface FixedAssetRecordOutput {
  fixed_asset_id: string;
  asset_code: string;
  branch_id: string;
  name: string;
  asset_account_id: string;
  asset_account_code: string;
  asset_account_name: string;
  acquisition_date: string;
  acquisition_cost_piasters: number;
  source_type: 'supplier_bill' | 'custody_tx' | 'opening_import' | 'manual';
  source_id: string | null;
  supplier_id: string | null;
  journal_entry_id: string | null;
  status: 'active' | 'disposed' | 'cancelled';
  notes: string | null;
  created_at: string;
}

export const accountingFixedAssetRegisterAction = defineAction<
  {
    branch_id: string;
    name: string;
    asset_account_id: string;
    acquisition_date?: string;
    acquisition_cost_piasters: number;
    source_type: 'supplier_bill' | 'custody_tx' | 'opening_import' | 'manual';
    source_id?: string;
    supplier_id?: string;
    journal_entry_id?: string;
    paid_from_account_id?: string;
    notes?: string;
  },
  FixedAssetRecordOutput
>({
  name: 'accounting.fixedAsset.register',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description:
    'Register a Fixed Asset under 1500 Fixed Assets (optionally posting acquisition GL if paid_from_account_id or opening equity is specified)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'fixed_asset',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.fixedAsset.register');
    const cost = requireInt(obj, 'acquisition_cost_piasters', 'accounting.fixedAsset.register');
    if (cost <= 0) {
      throw new Error('accounting.fixedAsset.register.acquisition_cost_piasters must be > 0');
    }
    const sourceType = optionalString(obj, 'source_type') ?? 'manual';
    if (
      sourceType !== 'supplier_bill' &&
      sourceType !== 'custody_tx' &&
      sourceType !== 'opening_import' &&
      sourceType !== 'manual'
    ) {
      throw new Error(`INVALID_FIXED_ASSET_SOURCE: '${sourceType}'`);
    }
    const acqDateRaw = optionalString(obj, 'acquisition_date');
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.fixedAsset.register'),
      name: requireString(obj, 'name', 'accounting.fixedAsset.register'),
      asset_account_id: requireString(obj, 'asset_account_id', 'accounting.fixedAsset.register'),
      acquisition_date: acqDateRaw ? parseIsoYearMonth(acqDateRaw).datePart : undefined,
      acquisition_cost_piasters: cost,
      source_type: sourceType,
      source_id: optionalString(obj, 'source_id'),
      supplier_id: optionalString(obj, 'supplier_id'),
      journal_entry_id: optionalString(obj, 'journal_entry_id'),
      paid_from_account_id: optionalString(obj, 'paid_from_account_id'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.fixed_asset_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    verifyAccountingChartIntegrity(ctx.db);
    assertBranchExists(ctx.db, input.branch_id);
    const assetAcc = assertFixedAssetLeafAccount(ctx.db, input.asset_account_id);
    const acqDate = input.acquisition_date ?? todayIsoDate();

    let journalEntryId = input.journal_entry_id ?? null;
    if (!journalEntryId && (input.paid_from_account_id || input.source_type === 'opening_import')) {
      assertPeriodOpenForDate(ctx.db, input.branch_id, acqDate);
      const creditLine: JournalLineInput = input.paid_from_account_id
        ? {
            account_id: resolveSelectableCashOrCustodyAccount(ctx.db, input.paid_from_account_id).id,
            debit_piasters: 0,
            credit_piasters: input.acquisition_cost_piasters,
            memo: `Fixed asset purchase: ${input.name}`,
          }
        : {
            system_role: 'owner_capital',
            debit_piasters: 0,
            credit_piasters: input.acquisition_cost_piasters,
            memo: `Opening fixed asset: ${input.name}`,
          };

      const je = postBalancedJournalEntry(ctx.db, {
        branchId: input.branch_id,
        entryDate: acqDate,
        description: `Fixed Asset ${input.name}`,
        referenceType: 'fixed_asset',
        referenceId: input.source_id ?? input.name,
        idempotencyKey: ctx.dryRun
          ? `dry_fa_je_${ctx.idempotencyKey}`
          : `fa_je_${ctx.idempotencyKey}`,
        createdBy: ctx.actorId ?? 'user_owner_default',
        lines: [
          {
            account_id: assetAcc.id,
            debit_piasters: input.acquisition_cost_piasters,
            credit_piasters: 0,
            memo: input.name,
          },
          creditLine,
        ],
      });
      journalEntryId = je.journal_entry_id;
    }

    const id = `fa_${crypto.randomUUID()}`;
    const assetCode = nextDocCode(ctx.db, 'fixed_assets', 'asset_code', 'FA', acqDate);
    const createdAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO fixed_assets (
          id, asset_code, branch_id, name, asset_account_id, acquisition_date,
          acquisition_cost_piasters, source_type, source_id, supplier_id,
          journal_entry_id, status, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        id,
        assetCode,
        input.branch_id,
        input.name,
        assetAcc.id,
        acqDate,
        input.acquisition_cost_piasters,
        input.source_type,
        input.source_id ?? null,
        input.supplier_id ?? null,
        journalEntryId,
        input.notes ?? null,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    return {
      fixed_asset_id: id,
      asset_code: assetCode,
      branch_id: input.branch_id,
      name: input.name,
      asset_account_id: assetAcc.id,
      asset_account_code: assetAcc.code,
      asset_account_name: assetAcc.name,
      acquisition_date: acqDate,
      acquisition_cost_piasters: input.acquisition_cost_piasters,
      source_type: input.source_type,
      source_id: input.source_id ?? null,
      supplier_id: input.supplier_id ?? null,
      journal_entry_id: journalEntryId,
      status: 'active',
      notes: input.notes ?? null,
      created_at: createdAt,
    };
  },
});

export const accountingFixedAssetDisposeAction = defineAction<
  { fixed_asset_id: string; status: 'disposed' | 'cancelled'; notes?: string },
  { fixed_asset_id: string; status: 'disposed' | 'cancelled' }
>({
  name: 'accounting.fixedAsset.dispose',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description: 'Mark a Fixed Asset status as disposed or cancelled',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'fixed_asset',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.fixedAsset.dispose');
    const st = optionalString(obj, 'status') ?? 'disposed';
    if (st !== 'disposed' && st !== 'cancelled') {
      throw new Error("status must be 'disposed' or 'cancelled'");
    }
    return {
      fixed_asset_id: requireString(obj, 'fixed_asset_id', 'accounting.fixedAsset.dispose'),
      status: st,
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(input) {
    return input.fixed_asset_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'accounting.fixedAsset.dispose');
    const row = ctx.db
      .prepare('SELECT id, branch_id FROM fixed_assets WHERE id = ?')
      .get(input.fixed_asset_id) as { id: string; branch_id: string } | undefined;
    if (!row) {
      throw new Error(`FIXED_ASSET_NOT_FOUND: '${input.fixed_asset_id}'`);
    }
    if (ctx.branchId && row.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: fixed asset '${row.id}' belongs to '${row.branch_id}', not '${ctx.branchId}'`,
      );
    }
    ctx.db
      .prepare('UPDATE fixed_assets SET status = ?, notes = COALESCE(?, notes) WHERE id = ?')
      .run(input.status, input.notes ?? null, row.id);
    return { fixed_asset_id: row.id, status: input.status };
  },
});

export const accountingFixedAssetListAction = defineAction<
  { branch_id?: string; status?: 'active' | 'disposed' | 'cancelled'; limit: number },
  { fixed_assets: FixedAssetRecordOutput[]; total_active_cost_piasters: number }
>({
  name: 'accounting.fixedAsset.list',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'List Fixed Assets and total active capitalization cost',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'fixed_asset',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'accounting.fixedAsset.list');
    const st = optionalString(obj, 'status');
    if (st && st !== 'active' && st !== 'disposed' && st !== 'cancelled') {
      throw new Error("status must be 'active', 'disposed', or 'cancelled'");
    }
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      status: st as 'active' | 'disposed' | 'cancelled' | undefined,
      limit: Math.max(1, Math.min(500, optionalInt(obj, 'limit') ?? 200)),
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('fa.branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.status) {
      clauses.push('fa.status = ?');
      params.push(input.status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT fa.*, a.code AS asset_account_code, a.name AS asset_account_name
         FROM fixed_assets fa
         JOIN accounts a ON a.id = fa.asset_account_id
         ${whereSql}
         ORDER BY fa.acquisition_date DESC, fa.created_at DESC
         LIMIT ?`,
      )
      .all(...params, input.limit) as unknown as Array<{
      id: string;
      asset_code: string;
      branch_id: string;
      name: string;
      asset_account_id: string;
      asset_account_code: string;
      asset_account_name: string;
      acquisition_date: string;
      acquisition_cost_piasters: number;
      source_type: 'supplier_bill' | 'custody_tx' | 'opening_import' | 'manual';
      source_id: string | null;
      supplier_id: string | null;
      journal_entry_id: string | null;
      status: 'active' | 'disposed' | 'cancelled';
      notes: string | null;
      created_at: string;
    }>;

    let totalActive = 0;
    const assets: FixedAssetRecordOutput[] = rows.map((r) => {
      const cost = Number(r.acquisition_cost_piasters);
      if (r.status === 'active') {
        totalActive += cost;
      }
      return {
        fixed_asset_id: r.id,
        asset_code: r.asset_code,
        branch_id: r.branch_id,
        name: r.name,
        asset_account_id: r.asset_account_id,
        asset_account_code: r.asset_account_code,
        asset_account_name: r.asset_account_name,
        acquisition_date: r.acquisition_date,
        acquisition_cost_piasters: cost,
        source_type: r.source_type,
        source_id: r.source_id,
        supplier_id: r.supplier_id,
        journal_entry_id: r.journal_entry_id,
        status: r.status,
        notes: r.notes,
        created_at: r.created_at,
      };
    });

    return {
      fixed_assets: assets,
      total_active_cost_piasters: totalActive,
    };
  },
});

// ============================================================
// 4. BRANCH OPERATIONAL DAY CUTOFF (branches.operational_day_cutoff_time)
// ============================================================
const CUTOFF_HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function computeOperationalDateForCutoff(now: Date, cutoffHhMm: string): string {
  const parts = cutoffHhMm.split(':');
  const cutH = Number.parseInt(parts[0] ?? '0', 10);
  const cutM = Number.parseInt(parts[1] ?? '0', 10);
  const curMinutes = now.getHours() * 60 + now.getMinutes();
  const cutMinutes = cutH * 60 + cutM;
  const target =
    curMinutes < cutMinutes ? new Date(now.getTime() - 24 * 60 * 60 * 1000) : new Date(now.getTime());
  const y = target.getFullYear();
  const m = String(target.getMonth() + 1).padStart(2, '0');
  const d = String(target.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const accountingBranchCutoffGetAction = defineAction<
  { branch_id: string },
  { branch_id: string; operational_day_cutoff_time: string; current_operational_date: string }
>({
  name: 'accounting.branchCutoff.get',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'Read operational day cutoff time (HH:MM) for a branch',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.branchCutoff.get');
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.branchCutoff.get'),
    };
  },
  getEntityId(input) {
    return input.branch_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertBranchExists(ctx.db, input.branch_id);
    const row = ctx.db
      .prepare('SELECT operational_day_cutoff_time FROM branches WHERE id = ?')
      .get(input.branch_id) as { operational_day_cutoff_time: string } | undefined;
    const cutoff = row?.operational_day_cutoff_time ?? '00:00';
    return {
      branch_id: input.branch_id,
      operational_day_cutoff_time: cutoff,
      current_operational_date: computeOperationalDateForCutoff(new Date(), cutoff),
    };
  },
});

export const accountingBranchCutoffSetAction = defineAction<
  { branch_id: string; operational_day_cutoff_time: string },
  { branch_id: string; operational_day_cutoff_time: string }
>({
  name: 'accounting.branchCutoff.set',
  module: 'accounting',
  permissionCode: 'core.branch.manage',
  description: 'Configure branch operational day cutoff time (HH:MM, e.g. 03:30)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.branchCutoff.set');
    const cutoff = requireString(
      obj,
      'operational_day_cutoff_time',
      'accounting.branchCutoff.set',
    );
    if (!CUTOFF_HHMM_RE.test(cutoff)) {
      throw new Error(
        `INVALID_CUTOFF_TIME: '${cutoff}' must be 24-hour HH:MM between 00:00 and 23:59`,
      );
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.branchCutoff.set'),
      operational_day_cutoff_time: cutoff,
    };
  },
  getEntityId(input) {
    return input.branch_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertBranchExists(ctx.db, input.branch_id);
    ctx.db
      .prepare('UPDATE branches SET operational_day_cutoff_time = ? WHERE id = ?')
      .run(input.operational_day_cutoff_time, input.branch_id);
    return {
      branch_id: input.branch_id,
      operational_day_cutoff_time: input.operational_day_cutoff_time,
    };
  },
});
