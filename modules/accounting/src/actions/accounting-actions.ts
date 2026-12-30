import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertOwnerOrDelegatedCapability,
  assertPathWithinAllowedRoots,
  defineAction,
  hasDelegatedCapability,
  type ActionTransactionContext,
  type Phase13DelegatableCapability,
} from '@nexcore/core';
import { ensureV26Schema, isV26SchemaApplied, isV27SchemaApplied } from '@nexcore/database';
import {
  buildCsvContent,
  buildXlsxBuffer,
  type DailyExportCellValue,
} from '../export-engine.js';
import {
  getAccountById,
  getAccountBySystemRole,
  listSelectableCashOrCustodyAccounts,
  parseIsoYearMonth,
  postBalancedJournalEntry,
  resolveDefaultCostCenterId,
  resolveSelectableCashOrCustodyAccount,
  verifyAccountingChartIntegrity,
  type AccountRow,
  type AccountType,
  type JournalLineInput,
  type PostedJournalResult,
  type SubledgerEntityType,
} from '../tax-and-rounding.js';

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function assertSensitiveAccountingActorRole(
  ctx: ActionTransactionContext,
  allowedRoles: readonly string[],
  actionName: string,
  delegatedCapability?: Phase13DelegatableCapability,
): void {
  if (ctx.actorType !== 'user') {
    return;
  }
  const actorRow = ctx.db
    .prepare(
      `SELECT u.id, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1`,
    )
    .get(ctx.actorId ?? '') as { id: string; role_code: string } | undefined;
  if (actorRow && allowedRoles.includes(actorRow.role_code)) {
    return;
  }
  if (
    actorRow &&
    delegatedCapability &&
    hasDelegatedCapability(ctx.db, actorRow.id, delegatedCapability)
  ) {
    return;
  }
  throw new Error(
    `RBAC_DENIED: role '${actorRow?.role_code ?? 'unknown'}' is not permitted to execute ${actionName}`,
  );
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

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean {
  const val = obj[field];
  return val === true || val === 1 || val === '1' || val === 'true';
}

function lastDayOfMonthIso(year: number, month: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

const VALID_SUBLEDGER_TYPES = new Set<SubledgerEntityType>([
  'supplier',
  'customer',
  'courier',
  'employee',
  'bank',
  'tax_authority',
]);

const VALID_EXPENSE_PAYMENT_ROLES = new Set([
  'cash_drawer',
  'main_safe',
  'instapay',
  'mobile_wallet',
  'bank_card_pos',
]);

const VALID_SAFE_TRANSFER_ROLES = new Set([
  'cash_drawer',
  'main_safe',
  'bank_card_pos',
  'mobile_wallet',
  'instapay',
]);

// ============================================================
// #31 accounting.journal.post
// ============================================================
export interface JournalPostInput {
  branch_id: string;
  period_id?: string;
  entry_date?: string;
  description: string;
  reference_type?: string;
  reference_id?: string;
  reversal_of_entry_id?: string;
  allow_control_account_override?: boolean;
  override_reason?: string;
  lines?: JournalLineInput[];
}

export interface JournalPostOutput {
  journal_entry_id: string;
  entry_number: string;
  branch_id: string;
  period_id: string;
  entry_date: string;
  total_debit_piasters: number;
  total_credit_piasters: number;
  line_count: number;
  reversal_of_entry_id: string | null;
}

export const accountingJournalPostAction = defineAction<JournalPostInput, JournalPostOutput>({
  name: 'accounting.journal.post',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description: 'Post a balanced double-entry journal entry (supports cross-period reversals)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'journal_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.journal.post');
    const reversalOf = optionalString(obj, 'reversal_of_entry_id');
    const rawLines = obj['lines'];
    let parsedLines: JournalLineInput[] | undefined;

    if (rawLines !== undefined) {
      const arr = parseArrayInput(rawLines, 'lines', 'accounting.journal.post');
      parsedLines = arr.map((item, idx) => {
        const rec = asRecord(item, `accounting.journal.post.lines[${idx}]`);
        const accountId = optionalString(rec, 'account_id');
        const systemRole = optionalString(rec, 'system_role');
        if (!accountId && !systemRole) {
          throw new Error(
            `accounting.journal.post.lines[${idx}] requires account_id or system_role`,
          );
        }
        const subType = optionalString(rec, 'subledger_entity_type');
        if (subType && !VALID_SUBLEDGER_TYPES.has(subType as SubledgerEntityType)) {
          throw new Error(`Invalid subledger_entity_type: ${subType}`);
        }
        const debitPiasters =
          rec['debit_piasters'] === undefined
            ? 0
            : requireInt(rec, 'debit_piasters', `accounting.journal.post.lines[${idx}]`);
        const creditPiasters =
          rec['credit_piasters'] === undefined
            ? 0
            : requireInt(rec, 'credit_piasters', `accounting.journal.post.lines[${idx}]`);

        return {
          account_id: accountId,
          system_role: systemRole,
          cost_center_id: optionalString(rec, 'cost_center_id') ?? null,
          subledger_entity_type: (subType as SubledgerEntityType | undefined) ?? null,
          subledger_entity_id: optionalString(rec, 'subledger_entity_id') ?? null,
          debit_piasters: debitPiasters,
          credit_piasters: creditPiasters,
          memo: optionalString(rec, 'memo') ?? null,
        };
      });
    } else if (!reversalOf) {
      throw new Error('accounting.journal.post.lines is required unless reversing an entry');
    }

    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.journal.post'),
      period_id: optionalString(obj, 'period_id'),
      entry_date: optionalString(obj, 'entry_date'),
      description: requireString(obj, 'description', 'accounting.journal.post'),
      reference_type: optionalString(obj, 'reference_type'),
      reference_id: optionalString(obj, 'reference_id'),
      reversal_of_entry_id: reversalOf,
      allow_control_account_override: optionalBoolean(obj, 'allow_control_account_override'),
      override_reason: optionalString(obj, 'override_reason'),
      lines: parsedLines,
    };
  },
  getEntityId(_input, output) {
    return output.journal_entry_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'accounting.sale_posted',
      aggregateType: 'journal_entry',
      aggregateId: output.journal_entry_id,
      payload: {
        journal_entry_id: output.journal_entry_id,
        entry_number: output.entry_number,
        branch_id: output.branch_id,
        period_id: output.period_id,
        total_debit_piasters: output.total_debit_piasters,
        reversal_of_entry_id: output.reversal_of_entry_id,
      },
    };
  },
  handler(ctx, input) {
    assertSensitiveAccountingActorRole(ctx, ['owner', 'accountant'], 'accounting.journal.post', 'erp.fiscal.manage');
    let lines = input.lines;
    if (!lines && input.reversal_of_entry_id) {
      const origLines = ctx.db
        .prepare(
          `SELECT account_id, subledger_entity_type, subledger_entity_id,
                  debit_piasters, credit_piasters, memo
           FROM journal_lines
           WHERE journal_entry_id = ?
           ORDER BY rowid ASC`,
        )
        .all(input.reversal_of_entry_id) as Array<{
        account_id: string;
        subledger_entity_type: SubledgerEntityType | null;
        subledger_entity_id: string | null;
        debit_piasters: number;
        credit_piasters: number;
        memo: string | null;
      }>;
      if (origLines.length < 2) {
        throw new Error(`REVERSAL_TARGET_NOT_FOUND: '${input.reversal_of_entry_id}'`);
      }
      lines = origLines.map((orig) => ({
        account_id: orig.account_id,
        subledger_entity_type: orig.subledger_entity_type,
        subledger_entity_id: orig.subledger_entity_id,
        debit_piasters: orig.credit_piasters,
        credit_piasters: orig.debit_piasters,
        memo: orig.memo ? `Reversal: ${orig.memo}` : 'Reversal entry',
      }));
    }

    if (!lines) {
      throw new Error('accounting.journal.post requires at least 2 journal lines');
    }

    const refTypeNorm = input.reference_type?.trim() ?? '';
    const isManualEntry =
      !input.reversal_of_entry_id &&
      (refTypeNorm === '' || refTypeNorm === 'manual' || refTypeNorm === 'manual_adjustment');

    if (isManualEntry) {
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
        }
        if (resolvedRole === 'inventory_asset') {
          const hasOverride =
            actorRoleCode === 'owner' &&
            input.allow_control_account_override === true &&
            typeof input.override_reason === 'string' &&
            input.override_reason.trim().length > 0;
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

    const entryDate = input.entry_date ?? todayIsoDate();
    const posted = postBalancedJournalEntry(ctx.db, {
      branchId: input.branch_id,
      periodId: input.period_id,
      entryDate,
      description: input.description,
      referenceType: input.reference_type ?? (input.reversal_of_entry_id ? 'reversal' : null),
      referenceId: input.reference_id ?? input.reversal_of_entry_id ?? null,
      reversalOfEntryId: input.reversal_of_entry_id ?? null,
      idempotencyKey: ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
      createdBy: ctx.actorId ?? 'user_owner_default',
      lines,
    });

    return {
      ...posted,
      reversal_of_entry_id: input.reversal_of_entry_id ?? null,
    };
  },
});

// ============================================================
// #31b accounting.journal.postFromPlugin (Phase 9 Business OS)
// ============================================================
export interface JournalPostFromPluginInput {
  branch_id: string;
  plugin_id: string;
  description: string;
  entry_date?: string;
  period_id?: string;
  reference_type?: string;
  reference_id?: string;
  lines: JournalLineInput[];
}

export interface JournalPostFromPluginOutput extends PostedJournalResult {
  source_plugin_id: string;
}

const DEFAULT_ENABLED_BUILTIN_PLUGINS: ReadonlySet<string> = new Set([
  'nexcore.plugin.nexcash',
  'nexcore.plugin.nexkitchen',
  'nexcore.plugin.nexstock',
  'nexcore.plugin.nexbooks',
  'nexcore.plugin.nexcrm',
  'nexcore.plugin.nexcustody',
  'nexcore.plugin.nexpulse',
  'nexcore.plugin.nexpilot',
  'nexcore.plugin.nexreports',
]);

export const accountingJournalPostFromPluginAction = defineAction<
  JournalPostFromPluginInput,
  JournalPostFromPluginOutput
>({
  name: 'accounting.journal.postFromPlugin',
  module: 'accounting',
  permissionCode: 'accounting.journal.post',
  description: 'Post a balanced double-entry journal entry originated from an active external or builtin plugin',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'journal_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.journal.postFromPlugin');
    const branchId = requireString(obj, 'branch_id', 'accounting.journal.postFromPlugin');
    const pluginId = requireString(obj, 'plugin_id', 'accounting.journal.postFromPlugin');
    const description = requireString(obj, 'description', 'accounting.journal.postFromPlugin');

    if (!pluginId.trim()) {
      throw new Error('accounting.journal.postFromPlugin requires non-empty plugin_id');
    }

    const rawLines = obj['lines'];
    if (rawLines === undefined) {
      throw new Error('accounting.journal.postFromPlugin requires lines array');
    }
    const arr = parseArrayInput(rawLines, 'lines', 'accounting.journal.postFromPlugin');
    if (arr.length < 2) {
      throw new Error('accounting.journal.postFromPlugin requires at least 2 lines');
    }

    let totalDebit = 0;
    let totalCredit = 0;

    const parsedLines = arr.map((item, idx) => {
      const rec = asRecord(item, `accounting.journal.postFromPlugin.lines[${idx}]`);
      const accountId = optionalString(rec, 'account_id');
      const accountCode = optionalString(rec, 'account_code');
      const systemRole = optionalString(rec, 'system_role');
      if (!accountId && !accountCode && !systemRole) {
        throw new Error(
          `accounting.journal.postFromPlugin.lines[${idx}] requires account_id, account_code, or system_role`,
        );
      }
      const subType = optionalString(rec, 'subledger_entity_type');
      if (subType && !VALID_SUBLEDGER_TYPES.has(subType as SubledgerEntityType)) {
        throw new Error(`Invalid subledger_entity_type: ${subType}`);
      }
      const debitPiasters =
        rec['debit_piasters'] === undefined
          ? 0
          : requireInt(rec, 'debit_piasters', `accounting.journal.postFromPlugin.lines[${idx}]`);
      const creditPiasters =
        rec['credit_piasters'] === undefined
          ? 0
          : requireInt(rec, 'credit_piasters', `accounting.journal.postFromPlugin.lines[${idx}]`);

      if (!Number.isInteger(debitPiasters) || debitPiasters < 0) {
        throw new Error(`accounting.journal.postFromPlugin.lines[${idx}].debit_piasters must be a non-negative integer`);
      }
      if (!Number.isInteger(creditPiasters) || creditPiasters < 0) {
        throw new Error(`accounting.journal.postFromPlugin.lines[${idx}].credit_piasters must be a non-negative integer`);
      }
      if (debitPiasters > 0 && creditPiasters > 0) {
        throw new Error(`accounting.journal.postFromPlugin.lines[${idx}] cannot have both debit > 0 and credit > 0`);
      }
      if (debitPiasters === 0 && creditPiasters === 0) {
        throw new Error(`accounting.journal.postFromPlugin.lines[${idx}] must have either debit > 0 or credit > 0`);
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

    return {
      branch_id: branchId,
      plugin_id: pluginId,
      period_id: optionalString(obj, 'period_id'),
      entry_date: optionalString(obj, 'entry_date'),
      description,
      reference_type: optionalString(obj, 'reference_type'),
      reference_id: optionalString(obj, 'reference_id'),
      lines: parsedLines,
    };
  },
  getEntityId(_input, output) {
    return output.journal_entry_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'accounting.plugin_journal_posted',
      aggregateType: 'journal_entry',
      aggregateId: output.journal_entry_id,
      payload: {
        journal_entry_id: output.journal_entry_id,
        entry_number: output.entry_number,
        branch_id: output.branch_id,
        period_id: output.period_id,
        total_debit_piasters: output.total_debit_piasters,
        source_plugin_id: output.source_plugin_id,
      },
    };
  },
  handler(ctx, input) {
    // 1. Fail-closed verification: require explicit active plugin_state OR default-enabled core plugin
    const stateRow = ctx.db
      .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
      .get(`plugin_state:${input.plugin_id}`, input.branch_id) as { value_json: string } | undefined;

    if (stateRow) {
      let parsed: { is_enabled?: boolean; is_installed?: boolean } | null = null;
      try {
        parsed = JSON.parse(stateRow.value_json) as { is_enabled?: boolean; is_installed?: boolean };
      } catch {
        throw new Error(
          `PLUGIN_NOT_ENABLED: invalid state for plugin '${input.plugin_id}' on branch '${input.branch_id}'`,
        );
      }
      if (!parsed || parsed.is_enabled !== true || parsed.is_installed === false) {
        throw new Error(
          `PLUGIN_NOT_ENABLED: plugin '${input.plugin_id}' is disabled or uninstalled for branch '${input.branch_id}'`,
        );
      }
    } else if (!DEFAULT_ENABLED_BUILTIN_PLUGINS.has(input.plugin_id)) {
      throw new Error(
        `PLUGIN_NOT_ENABLED: plugin '${input.plugin_id}' is not installed or enabled for branch '${input.branch_id}'`,
      );
    }

    // 2. Post balanced journal entry via kernel engine
    const entryDate = input.entry_date ?? todayIsoDate();
    const posted = postBalancedJournalEntry(ctx.db, {
      branchId: input.branch_id,
      periodId: input.period_id,
      entryDate,
      description: `[${input.plugin_id}] ${input.description}`,
      referenceType: input.reference_type ?? 'plugin',
      referenceId: input.reference_id ?? input.plugin_id,
      idempotencyKey: ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
      createdBy: ctx.actorId ?? 'user_owner_default',
      lines: input.lines,
    });

    return {
      ...posted,
      source_plugin_id: input.plugin_id,
    };
  },
});

// ============================================================
// #32 accounting.expenseCategory.create
// ============================================================
export interface ExpenseCategoryCreateInput {
  id?: string;
  name: string;
  account_id: string;
}

export interface ExpenseCategoryCreateOutput {
  id: string;
  name: string;
  account_id: string;
  is_active: number;
}

export const accountingExpenseCategoryCreateAction = defineAction<
  ExpenseCategoryCreateInput,
  ExpenseCategoryCreateOutput
>({
  name: 'accounting.expenseCategory.create',
  module: 'accounting',
  permissionCode: 'accounting.expense.manage',
  description: 'Create an active branch expense category linked to a ledger account',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'expense_category',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.expenseCategory.create');
    return {
      id: optionalString(obj, 'id'),
      name: requireString(obj, 'name', 'accounting.expenseCategory.create'),
      account_id: requireString(obj, 'account_id', 'accounting.expenseCategory.create'),
    };
  },
  getEntityId(_input, output) {
    return output.id;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);
    const account = getAccountById(ctx.db, input.account_id);
    const id = input.id ?? `expcat_${crypto.randomUUID()}`;

    ctx.db
      .prepare(
        `INSERT INTO expense_categories (id, name, account_id, is_active)
         VALUES (?, ?, ?, 1)`,
      )
      .run(id, input.name, account.id);

    return {
      id,
      name: input.name,
      account_id: account.id,
      is_active: 1,
    };
  },
});

// ============================================================
// #33 accounting.expense.record
// ============================================================
export type ExpensePaymentAccountRole =
  | 'cash_drawer'
  | 'main_safe'
  | 'instapay'
  | 'mobile_wallet'
  | 'bank_card_pos';

export interface ExpenseRecordInput {
  branch_id: string;
  shift_id: string;
  category_id: string;
  amount_piasters: number;
  paid_from_account_role: ExpensePaymentAccountRole;
  approved_by_user_id?: string;
  notes?: string;
  entry_date?: string;
  period_id?: string;
  cost_center_id?: string;
  save_as_draft?: boolean;
}

export interface ExpenseRecordOutput {
  expense_id: string;
  branch_id: string;
  shift_id: string;
  category_id: string;
  expense_account_id: string;
  paid_from_account_id: string;
  amount_piasters: number;
  approved_by_user_id: string | null;
  journal_entry_id: string | null;
  accounting_status: 'posted' | 'pending';
  docstatus?: 0 | 1;
  cost_center_id?: string | null;
}

export const accountingExpenseRecordAction = defineAction<ExpenseRecordInput, ExpenseRecordOutput>({
  name: 'accounting.expense.record',
  module: 'accounting',
  permissionCode: 'accounting.expense.record',
  description:
    'Record an operational expense and enforce branch cash-drawer expense approval limits (supports optional save_as_draft and cost_center_id)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'expense',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.expense.record');
    const amount = requireInt(obj, 'amount_piasters', 'accounting.expense.record');
    if (amount <= 0) {
      throw new Error('accounting.expense.record.amount_piasters must be > 0');
    }
    const role = requireString(obj, 'paid_from_account_role', 'accounting.expense.record');
    if (!VALID_EXPENSE_PAYMENT_ROLES.has(role)) {
      throw new Error(`Invalid paid_from_account_role: '${role}'`);
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.expense.record'),
      shift_id: requireString(obj, 'shift_id', 'accounting.expense.record'),
      category_id: requireString(obj, 'category_id', 'accounting.expense.record'),
      amount_piasters: amount,
      paid_from_account_role: role as ExpensePaymentAccountRole,
      approved_by_user_id: optionalString(obj, 'approved_by_user_id'),
      notes: optionalString(obj, 'notes'),
      entry_date: optionalString(obj, 'entry_date'),
      period_id: optionalString(obj, 'period_id'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
      save_as_draft: optionalBoolean(obj, 'save_as_draft'),
    };
  },
  getEntityId(_input, output) {
    return output.expense_id;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);

    const branchRow = ctx.db
      .prepare('SELECT id, drawer_expense_max_piasters FROM branches WHERE id = ?')
      .get(input.branch_id) as { id: string; drawer_expense_max_piasters: number } | undefined;
    if (!branchRow) {
      throw new Error(`BRANCH_NOT_FOUND: '${input.branch_id}'`);
    }

    const shiftRow = ctx.db
      .prepare('SELECT id, branch_id, cashier_user_id FROM shifts WHERE id = ?')
      .get(input.shift_id) as
      | { id: string; branch_id: string; cashier_user_id: string }
      | undefined;
    if (!shiftRow || shiftRow.branch_id !== input.branch_id) {
      throw new Error(`SHIFT_NOT_FOUND_IN_BRANCH: '${input.shift_id}'`);
    }

    const categoryRow = ctx.db
      .prepare('SELECT id, name, account_id, is_active FROM expense_categories WHERE id = ?')
      .get(input.category_id) as
      | { id: string; name: string; account_id: string; is_active: number }
      | undefined;
    if (!categoryRow || categoryRow.is_active !== 1) {
      throw new Error(`EXPENSE_CATEGORY_NOT_FOUND_OR_INACTIVE: '${input.category_id}'`);
    }

    const expenseAccount = getAccountById(ctx.db, categoryRow.account_id);
    const paymentAccount = getAccountBySystemRole(ctx.db, input.paid_from_account_role);
    const effectiveApproverId = input.approved_by_user_id ?? ctx.overrideByUserId ?? null;
    const expenseId = `exp_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();

    if (input.save_as_draft) {
      ensureV26Schema(ctx.db);
      let resolvedCc: string | null = null;
      if (input.cost_center_id) {
        const ccRow = ctx.db
          .prepare('SELECT id, is_active, is_group FROM cost_centers WHERE id = ?')
          .get(input.cost_center_id) as
          | { id: string; is_active: number; is_group: number }
          | undefined;
        if (!ccRow || ccRow.is_active !== 1 || ccRow.is_group !== 0) {
          throw new Error(
            `INVALID_COST_CENTER: '${input.cost_center_id}' not found, inactive, or is a group cost center`,
          );
        }
        resolvedCc = ccRow.id;
      } else {
        resolvedCc = resolveDefaultCostCenterId(ctx.db, input.branch_id);
      }

      ctx.db
        .prepare(
          `INSERT INTO expenses (
            id, branch_id, shift_id, category_id, amount_piasters,
            paid_from_account_role, approved_by_user_id, notes,
            journal_entry_id, accounting_status, docstatus, cost_center_id,
            idempotency_key, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', 0, ?, ?, ?, ?)`,
        )
        .run(
          expenseId,
          input.branch_id,
          input.shift_id,
          input.category_id,
          input.amount_piasters,
          input.paid_from_account_role,
          effectiveApproverId,
          input.notes ?? null,
          resolvedCc,
          ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
          ctx.actorId ?? 'user_owner_default',
          createdAt,
        );

      return {
        expense_id: expenseId,
        branch_id: input.branch_id,
        shift_id: input.shift_id,
        category_id: input.category_id,
        expense_account_id: expenseAccount.id,
        paid_from_account_id: paymentAccount.id,
        amount_piasters: input.amount_piasters,
        approved_by_user_id: effectiveApproverId,
        journal_entry_id: null,
        accounting_status: 'pending',
        docstatus: 0,
        cost_center_id: resolvedCc,
      };
    }

    if (
      input.paid_from_account_role === 'cash_drawer' &&
      input.amount_piasters > branchRow.drawer_expense_max_piasters
    ) {
      if (!effectiveApproverId) {
        throw new Error(
          `DRAWER_EXPENSE_CAP_EXCEEDED: ${input.amount_piasters} exceeds drawer cap ${branchRow.drawer_expense_max_piasters}; manager/owner approved_by_user_id is required`,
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

    const v26 = isV26SchemaApplied(ctx.db);
    const resolvedCc = v26
      ? (input.cost_center_id ?? resolveDefaultCostCenterId(ctx.db, input.branch_id))
      : null;
    const entryDate = input.entry_date ?? todayIsoDate();
    const jeResult = postBalancedJournalEntry(ctx.db, {
      branchId: input.branch_id,
      periodId: input.period_id,
      entryDate,
      description: `Expense (${categoryRow.name})${input.notes ? `: ${input.notes}` : ''}`,
      referenceType: 'expense',
      referenceId: expenseId,
      idempotencyKey: ctx.dryRun ? `dry_je_${ctx.idempotencyKey}` : `je_${ctx.idempotencyKey}`,
      createdBy: ctx.actorId ?? 'user_owner_default',
      lines: [
        {
          account_id: expenseAccount.id,
          cost_center_id: input.cost_center_id ?? null,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Expense ${categoryRow.name}`,
        },
        {
          account_id: paymentAccount.id,
          cost_center_id: input.cost_center_id ?? null,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `Paid from ${input.paid_from_account_role}`,
        },
      ],
    });

    if (v26) {
      ctx.db
        .prepare(
          `INSERT INTO expenses (
            id, branch_id, shift_id, category_id, amount_piasters,
            paid_from_account_role, approved_by_user_id, notes,
            journal_entry_id, accounting_status, docstatus, cost_center_id,
            idempotency_key, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', 1, ?, ?, ?, ?)`,
        )
        .run(
          expenseId,
          input.branch_id,
          input.shift_id,
          input.category_id,
          input.amount_piasters,
          input.paid_from_account_role,
          effectiveApproverId,
          input.notes ?? null,
          jeResult.journal_entry_id,
          resolvedCc,
          ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
          ctx.actorId ?? 'user_owner_default',
          createdAt,
        );
    } else {
      ctx.db
        .prepare(
          `INSERT INTO expenses (
            id, branch_id, shift_id, category_id, amount_piasters,
            paid_from_account_role, approved_by_user_id, notes,
            journal_entry_id, accounting_status, idempotency_key,
            created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?)`,
        )
        .run(
          expenseId,
          input.branch_id,
          input.shift_id,
          input.category_id,
          input.amount_piasters,
          input.paid_from_account_role,
          effectiveApproverId,
          input.notes ?? null,
          jeResult.journal_entry_id,
          ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
          ctx.actorId ?? 'user_owner_default',
          createdAt,
        );
    }

    return {
      expense_id: expenseId,
      branch_id: input.branch_id,
      shift_id: input.shift_id,
      category_id: input.category_id,
      expense_account_id: expenseAccount.id,
      paid_from_account_id: paymentAccount.id,
      amount_piasters: input.amount_piasters,
      approved_by_user_id: effectiveApproverId,
      journal_entry_id: jeResult.journal_entry_id,
      accounting_status: 'posted',
      ...(v26 ? { docstatus: 1 as const, cost_center_id: resolvedCc } : {}),
    };
  },
});

// ============================================================
// #34 accounting.safe.transfer
// ============================================================
export interface SafeTransferInput {
  branch_id: string;
  from_account_role?: string;
  to_account_role?: string;
  from_account_id?: string;
  to_account_id?: string;
  amount_piasters: number;
  entry_date?: string;
  period_id?: string;
  description?: string;
  cost_center_id?: string;
}

export interface SafeTransferOutput {
  journal_entry_id: string;
  entry_number: string;
  branch_id: string;
  from_account_id: string;
  to_account_id: string;
  amount_piasters: number;
}

export const accountingSafeTransferAction = defineAction<SafeTransferInput, SafeTransferOutput>({
  name: 'accounting.safe.transfer',
  module: 'accounting',
  permissionCode: 'accounting.safe.transfer',
  description: 'Transfer funds between cash drawer, main safe, bank, and custody accounts',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'journal_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.safe.transfer');
    const fromAccountId = optionalString(obj, 'from_account_id');
    const toAccountId = optionalString(obj, 'to_account_id');
    const fromRole = optionalString(obj, 'from_account_role');
    const toRole = optionalString(obj, 'to_account_role');

    if (!fromAccountId && !fromRole) {
      throw new Error('accounting.safe.transfer requires from_account_id or from_account_role');
    }
    if (!toAccountId && !toRole) {
      throw new Error('accounting.safe.transfer requires to_account_id or to_account_role');
    }
    if (fromRole && !VALID_SAFE_TRANSFER_ROLES.has(fromRole)) {
      throw new Error(`Invalid from_account_role: '${fromRole}'`);
    }
    if (toRole && !VALID_SAFE_TRANSFER_ROLES.has(toRole)) {
      throw new Error(`Invalid to_account_role: '${toRole}'`);
    }
    if (fromAccountId && toAccountId && fromAccountId === toAccountId) {
      throw new Error('from_account_id and to_account_id must differ');
    }
    if (!fromAccountId && !toAccountId && fromRole === toRole) {
      throw new Error('from_account_role and to_account_role must differ');
    }
    const amount = requireInt(obj, 'amount_piasters', 'accounting.safe.transfer');
    if (amount <= 0) {
      throw new Error('accounting.safe.transfer.amount_piasters must be > 0');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.safe.transfer'),
      from_account_role: fromRole,
      to_account_role: toRole,
      from_account_id: fromAccountId,
      to_account_id: toAccountId,
      amount_piasters: amount,
      entry_date: optionalString(obj, 'entry_date'),
      period_id: optionalString(obj, 'period_id'),
      description: optionalString(obj, 'description'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.journal_entry_id;
  },
  handler(ctx, input) {
    assertSensitiveAccountingActorRole(ctx, ['owner', 'accountant'], 'accounting.safe.transfer', 'erp.payment.entry');
    const fromAccount = input.from_account_id
      ? resolveSelectableCashOrCustodyAccount(ctx.db, input.from_account_id)
      : getAccountBySystemRole(ctx.db, input.from_account_role!);
    const toAccount = input.to_account_id
      ? resolveSelectableCashOrCustodyAccount(ctx.db, input.to_account_id)
      : getAccountBySystemRole(ctx.db, input.to_account_role!);
    if (fromAccount.id === toAccount.id) {
      throw new Error('from_account and to_account must differ');
    }
    const entryDate = input.entry_date ?? todayIsoDate();
    const fromLabel = input.from_account_role ?? fromAccount.code;
    const toLabel = input.to_account_role ?? toAccount.code;

    const jeResult = postBalancedJournalEntry(ctx.db, {
      branchId: input.branch_id,
      periodId: input.period_id,
      entryDate,
      description:
        input.description ?? `Safe transfer ${fromAccount.name} -> ${toAccount.name}`,
      referenceType: 'safe_transfer',
      referenceId: `${fromLabel}_to_${toLabel}`,
      idempotencyKey: ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
      createdBy: ctx.actorId ?? 'user_owner_default',
      lines: [
        {
          account_id: toAccount.id,
          cost_center_id: input.cost_center_id,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Transfer in (${toAccount.name})`,
        },
        {
          account_id: fromAccount.id,
          cost_center_id: input.cost_center_id,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `Transfer out (${fromAccount.name})`,
        },
      ],
    });

    return {
      journal_entry_id: jeResult.journal_entry_id,
      entry_number: jeResult.entry_number,
      branch_id: input.branch_id,
      from_account_id: fromAccount.id,
      to_account_id: toAccount.id,
      amount_piasters: input.amount_piasters,
    };
  },
});

// ============================================================
// #35 accounting.openingBalance.set
// ============================================================
export interface OpeningBalanceSetInput {
  branch_id: string;
  account_id: string;
  amount_piasters: number;
  as_of_date: string;
  contra_equity_account_id?: string;
  description?: string;
}

export interface OpeningBalanceSetOutput {
  opening_balance_id: string;
  journal_entry_id: string;
  entry_number: string;
  branch_id: string;
  account_id: string;
  contra_equity_account_id: string;
  amount_piasters: number;
  as_of_date: string;
}

function resolveOpeningBalanceDirection(accountType: AccountType, amountPiasters: number): {
  targetDebit: number;
  targetCredit: number;
} {
  const absAmount = Math.abs(amountPiasters);
  const isNormalDebit = accountType === 'asset' || accountType === 'expense';
  if (amountPiasters > 0) {
    return isNormalDebit
      ? { targetDebit: absAmount, targetCredit: 0 }
      : { targetDebit: 0, targetCredit: absAmount };
  }
  return isNormalDebit
    ? { targetDebit: 0, targetCredit: absAmount }
    : { targetDebit: absAmount, targetCredit: 0 };
}

export const accountingOpeningBalanceSetAction = defineAction<
  OpeningBalanceSetInput,
  OpeningBalanceSetOutput
>({
  name: 'accounting.openingBalance.set',
  module: 'accounting',
  permissionCode: 'accounting.period.manage',
  description: 'Set branch opening balance for an account against owner_capital equity',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'opening_balance',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.openingBalance.set');
    const amount = requireInt(obj, 'amount_piasters', 'accounting.openingBalance.set');
    if (amount === 0) {
      throw new Error('accounting.openingBalance.set.amount_piasters must be non-zero');
    }
    const asOfDate = requireString(obj, 'as_of_date', 'accounting.openingBalance.set');
    const { datePart } = parseIsoYearMonth(asOfDate);
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.openingBalance.set'),
      account_id: requireString(obj, 'account_id', 'accounting.openingBalance.set'),
      amount_piasters: amount,
      as_of_date: datePart,
      contra_equity_account_id: optionalString(obj, 'contra_equity_account_id'),
      description: optionalString(obj, 'description'),
    };
  },
  getEntityId(_input, output) {
    return output.opening_balance_id;
  },
  handler(ctx, input) {
    assertOwnerOrDelegatedCapability(ctx, 'erp.opening.balance', 'accounting.openingBalance.set');
    verifyAccountingChartIntegrity(ctx.db);

    const targetAccount = getAccountById(ctx.db, input.account_id);
    const contraAccount = input.contra_equity_account_id
      ? getAccountById(ctx.db, input.contra_equity_account_id)
      : getAccountBySystemRole(ctx.db, 'owner_capital');

    if (targetAccount.id === contraAccount.id) {
      throw new Error('Cannot post opening balance directly against the same contra equity account');
    }

    const { targetDebit, targetCredit } = resolveOpeningBalanceDirection(
      targetAccount.account_type,
      input.amount_piasters,
    );

    const openingBalanceId = `ob_${crypto.randomUUID()}`;
    const jeResult = postBalancedJournalEntry(ctx.db, {
      branchId: input.branch_id,
      entryDate: input.as_of_date,
      description: input.description ?? `Opening balance for ${targetAccount.code} (${targetAccount.name})`,
      referenceType: 'opening_balance',
      referenceId: openingBalanceId,
      idempotencyKey: ctx.dryRun ? `dry_je_${ctx.idempotencyKey}` : `je_${ctx.idempotencyKey}`,
      createdBy: ctx.actorId ?? 'user_owner_default',
      lines: [
        {
          account_id: targetAccount.id,
          debit_piasters: targetDebit,
          credit_piasters: targetCredit,
          memo: `Opening balance (${input.as_of_date})`,
        },
        {
          account_id: contraAccount.id,
          debit_piasters: targetCredit,
          credit_piasters: targetDebit,
          memo: `Contra equity (${targetAccount.code})`,
        },
      ],
    });

    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO opening_balances (
          id, branch_id, account_id, contra_equity_account_id,
          amount_piasters, as_of_date, journal_entry_id,
          idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        openingBalanceId,
        input.branch_id,
        targetAccount.id,
        contraAccount.id,
        input.amount_piasters,
        input.as_of_date,
        jeResult.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        createdAt,
      );

    return {
      opening_balance_id: openingBalanceId,
      journal_entry_id: jeResult.journal_entry_id,
      entry_number: jeResult.entry_number,
      branch_id: input.branch_id,
      account_id: targetAccount.id,
      contra_equity_account_id: contraAccount.id,
      amount_piasters: input.amount_piasters,
      as_of_date: input.as_of_date,
    };
  },
});

// ============================================================
// #36 accounting.period.close
// ============================================================
export interface PeriodCloseInput {
  branch_id: string;
  year: number;
  month: number;
  closed_by_user_id: string;
  close_to_retained_earnings?: boolean;
}

export interface PeriodCloseOutput {
  period_id: string;
  branch_id: string;
  year: number;
  month: number;
  status: 'closed';
  closed_at: string;
  closed_by: string;
  entry_count: number;
  total_debit_piasters: number;
  total_credit_piasters: number;
  closing_journal_entry_id: string | null;
  net_income_closed_piasters: number;
}

export const accountingPeriodCloseAction = defineAction<PeriodCloseInput, PeriodCloseOutput>({
  name: 'accounting.period.close',
  module: 'accounting',
  permissionCode: 'accounting.period.close',
  description:
    'Close a monthly accounting period, optionally transferring P&L accounts (4xxx/5xxx/6xxx) to Retained Earnings (3030), and lock further posting',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'accounting_period',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.period.close');
    const year = requireInt(obj, 'year', 'accounting.period.close');
    const month = requireInt(obj, 'month', 'accounting.period.close');
    if (year < 2020) {
      throw new Error('accounting.period.close.year must be >= 2020');
    }
    if (month < 1 || month > 12) {
      throw new Error('accounting.period.close.month must be between 1 and 12');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.period.close'),
      year,
      month,
      closed_by_user_id: requireString(obj, 'closed_by_user_id', 'accounting.period.close'),
      close_to_retained_earnings: optionalBoolean(obj, 'close_to_retained_earnings'),
    };
  },
  getEntityId(_input, output) {
    return output.period_id;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);

    const branchRow = ctx.db
      .prepare('SELECT id FROM branches WHERE id = ?')
      .get(input.branch_id) as { id: string } | undefined;
    if (!branchRow) {
      throw new Error(`BRANCH_NOT_FOUND: '${input.branch_id}'`);
    }

    const userRow = ctx.db
      .prepare('SELECT id, is_active FROM users WHERE id = ?')
      .get(input.closed_by_user_id) as { id: string; is_active: number } | undefined;
    if (!userRow || userRow.is_active !== 1) {
      throw new Error(`USER_NOT_FOUND_OR_INACTIVE: '${input.closed_by_user_id}'`);
    }

    let periodRow = ctx.db
      .prepare(
        `SELECT id, status
         FROM accounting_periods
         WHERE branch_id = ? AND year = ? AND month = ?`,
      )
      .get(input.branch_id, input.year, input.month) as
      | { id: string; status: 'open' | 'closed' }
      | undefined;

    if (!periodRow) {
      const newPeriodId = `period_${input.branch_id}_${String(input.year)}_${String(input.month).padStart(2, '0')}`;
      ctx.db
        .prepare(
          `INSERT INTO accounting_periods (id, branch_id, year, month, status, closed_at, closed_by)
           VALUES (?, ?, ?, ?, 'open', NULL, NULL)`,
        )
        .run(newPeriodId, input.branch_id, input.year, input.month);
      periodRow = { id: newPeriodId, status: 'open' };
    } else if (periodRow.status === 'closed') {
      throw new Error(
        `PERIOD_ALREADY_CLOSED: ${input.branch_id} ${input.year}-${String(input.month).padStart(2, '0')}`,
      );
    }

    let closingJournalEntryId: string | null = null;
    let netIncomeClosedPiasters = 0;

    if (input.close_to_retained_earnings) {
      const plRows = ctx.db
        .prepare(
          `SELECT a.id AS account_id,
                  a.code AS account_code,
                  a.account_type,
                  COALESCE(SUM(jl.debit_piasters), 0) AS sum_debit,
                  COALESCE(SUM(jl.credit_piasters), 0) AS sum_credit
           FROM journal_entries je
           JOIN journal_lines jl ON jl.journal_entry_id = je.id
           JOIN accounts a ON a.id = jl.account_id
           WHERE je.period_id = ?
             AND je.branch_id = ?
             AND a.account_type IN ('revenue', 'expense')
           GROUP BY a.id, a.code, a.account_type
           ORDER BY a.code ASC`,
        )
        .all(periodRow.id, input.branch_id) as Array<{
        account_id: string;
        account_code: string;
        account_type: 'revenue' | 'expense';
        sum_debit: number;
        sum_credit: number;
      }>;

      const closingLines: JournalLineInput[] = [];
      let netCreditMinusDebit = 0;

      for (const row of plRows) {
        const debit = Number(row.sum_debit);
        const credit = Number(row.sum_credit);
        const diff = credit - debit; // positive = net credit balance (typical revenue); negative = net debit (typical expense)
        if (diff === 0) continue;

        netCreditMinusDebit += diff;
        if (diff > 0) {
          // Close net credit balance by debiting the account
          closingLines.push({
            account_id: row.account_id,
            debit_piasters: diff,
            credit_piasters: 0,
            memo: `Period close ${input.year}-${String(input.month).padStart(2, '0')} (${row.account_code})`,
          });
        } else {
          // Close net debit balance by crediting the account
          closingLines.push({
            account_id: row.account_id,
            debit_piasters: 0,
            credit_piasters: Math.abs(diff),
            memo: `Period close ${input.year}-${String(input.month).padStart(2, '0')} (${row.account_code})`,
          });
        }
      }

      if (closingLines.length > 0) {
        netIncomeClosedPiasters = netCreditMinusDebit;
        if (netCreditMinusDebit > 0) {
          closingLines.push({
            system_role: 'retained_earnings',
            debit_piasters: 0,
            credit_piasters: netCreditMinusDebit,
            memo: `Transfer net income to Retained Earnings (${input.year}-${String(input.month).padStart(2, '0')})`,
          });
        } else if (netCreditMinusDebit < 0) {
          closingLines.push({
            system_role: 'retained_earnings',
            debit_piasters: Math.abs(netCreditMinusDebit),
            credit_piasters: 0,
            memo: `Transfer net loss to Retained Earnings (${input.year}-${String(input.month).padStart(2, '0')})`,
          });
        }

        const closingJe = postBalancedJournalEntry(ctx.db, {
          branchId: input.branch_id,
          periodId: periodRow.id,
          entryDate: lastDayOfMonthIso(input.year, input.month),
          description: `Period Closing Voucher ${input.year}-${String(input.month).padStart(2, '0')} -> Retained Earnings (3030)`,
          referenceType: 'period_close',
          referenceId: periodRow.id,
          idempotencyKey: ctx.dryRun
            ? `dry_period_close_je_${periodRow.id}_${ctx.idempotencyKey}`
            : `period_close_je_${periodRow.id}_${ctx.idempotencyKey}`,
          createdBy: input.closed_by_user_id,
          lines: closingLines,
        });
        closingJournalEntryId = closingJe.journal_entry_id;
      }
    }

    const summary = ctx.db
      .prepare(
        `SELECT COUNT(DISTINCT je.id) AS entry_count,
                COALESCE(SUM(jl.debit_piasters), 0) AS total_debit_piasters,
                COALESCE(SUM(jl.credit_piasters), 0) AS total_credit_piasters
         FROM journal_entries je
         LEFT JOIN journal_lines jl ON jl.journal_entry_id = je.id
         WHERE je.period_id = ?`,
      )
      .get(periodRow.id) as {
      entry_count: number;
      total_debit_piasters: number;
      total_credit_piasters: number;
    };

    if (summary.total_debit_piasters !== summary.total_credit_piasters) {
      throw new Error(
        `PERIOD_UNBALANCED: debits (${summary.total_debit_piasters}) !== credits (${summary.total_credit_piasters})`,
      );
    }

    const closedAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE accounting_periods
         SET status = 'closed', closed_at = ?, closed_by = ?
         WHERE id = ?`,
      )
      .run(closedAt, input.closed_by_user_id, periodRow.id);

    return {
      period_id: periodRow.id,
      branch_id: input.branch_id,
      year: input.year,
      month: input.month,
      status: 'closed',
      closed_at: closedAt,
      closed_by: input.closed_by_user_id,
      entry_count: Number(summary.entry_count),
      total_debit_piasters: Number(summary.total_debit_piasters),
      total_credit_piasters: Number(summary.total_credit_piasters),
      closing_journal_entry_id: closingJournalEntryId,
      net_income_closed_piasters: netIncomeClosedPiasters,
    };
  },
});

// ============================================================
// #37 accounting.reconcile.outbox
// ============================================================
export interface ReconcileOutboxInput {
  branch_id: string;
  shift_id: string;
}

export interface ReconcileOutboxOutput {
  branch_id: string;
  shift_id: string;
  pending_outbox_count: number;
  dead_letter_outbox_count: number;
  escalated_outbox_count: number;
  unposted_expenses_count: number;
  unposted_deposits_count: number;
  unposted_tip_payouts_count: number;
  is_reconciled: boolean;
}

export const accountingReconcileOutboxAction = defineAction<
  ReconcileOutboxInput,
  ReconcileOutboxOutput
>({
  name: 'accounting.reconcile.outbox',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'Inspect outbox delivery status and unposted accounting records for a branch shift',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'shift',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.reconcile.outbox');
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.reconcile.outbox'),
      shift_id: requireString(obj, 'shift_id', 'accounting.reconcile.outbox'),
    };
  },
  getEntityId(input) {
    return input.shift_id;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);

    const shiftRow = ctx.db
      .prepare('SELECT id, branch_id FROM shifts WHERE id = ?')
      .get(input.shift_id) as { id: string; branch_id: string } | undefined;
    if (!shiftRow || shiftRow.branch_id !== input.branch_id) {
      throw new Error(`SHIFT_NOT_FOUND_IN_BRANCH: '${input.shift_id}'`);
    }

    const countOutboxByStatus = (status: string): number => {
      const row = ctx.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM event_outbox
           WHERE status = ?
             AND (shift_id = ? OR shift_id IS NULL)`,
        )
        .get(status, input.shift_id) as { cnt: number } | undefined;
      return Number(row?.cnt ?? 0);
    };

    const v26Active = isV26SchemaApplied(ctx.db);
    const unpostedExpenses = Number(
      (
        ctx.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM expenses
             WHERE branch_id = ? AND shift_id = ? AND accounting_status <> 'posted'${v26Active ? ' AND docstatus <> 0' : ''}`,
          )
          .get(input.branch_id, input.shift_id) as { cnt: number } | undefined
      )?.cnt ?? 0,
    );

    const unpostedDeposits = Number(
      (
        ctx.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM shift_deposits
             WHERE shift_id = ? AND accounting_status <> 'posted'`,
          )
          .get(input.shift_id) as { cnt: number } | undefined
      )?.cnt ?? 0,
    );

    const unpostedTips = Number(
      (
        ctx.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM tip_payouts
             WHERE shift_id = ? AND accounting_status <> 'posted'`,
          )
          .get(input.shift_id) as { cnt: number } | undefined
      )?.cnt ?? 0,
    );

    const pendingOutboxCount = countOutboxByStatus('pending');
    const deadLetterCount = countOutboxByStatus('dead_letter');
    const escalatedCount = countOutboxByStatus('escalated');

    const isReconciled =
      pendingOutboxCount === 0 &&
      deadLetterCount === 0 &&
      escalatedCount === 0 &&
      unpostedExpenses === 0 &&
      unpostedDeposits === 0 &&
      unpostedTips === 0;

    return {
      branch_id: input.branch_id,
      shift_id: input.shift_id,
      pending_outbox_count: pendingOutboxCount,
      dead_letter_outbox_count: deadLetterCount,
      escalated_outbox_count: escalatedCount,
      unposted_expenses_count: unpostedExpenses,
      unposted_deposits_count: unpostedDeposits,
      unposted_tip_payouts_count: unpostedTips,
      is_reconciled: isReconciled,
    };
  },
});

// ============================================================
// #38 accounting.reports.balances
// ============================================================
export interface ReportBalancesInput {
  branch_id: string;
  as_of_date?: string;
}

export interface AccountBalanceLine {
  account_id: string;
  code: string;
  name: string;
  account_type: AccountType;
  system_role: string | null;
  parent_account_id?: string | null;
  is_group?: 0 | 1;
  total_debit_piasters: number;
  total_credit_piasters: number;
  net_balance_piasters: number;
  debit_balance_piasters: number;
  credit_balance_piasters: number;
}

export interface ReportBalancesOutput {
  branch_id: string;
  as_of_date: string | null;
  accounts: AccountBalanceLine[];
  total_debits_piasters: number;
  total_credits_piasters: number;
  trial_balance_debit_piasters: number;
  trial_balance_credit_piasters: number;
  is_balanced: boolean;
}

export interface ReportBalancesInput {
  branch_id: string;
  as_of_date?: string;
  include_closing?: boolean;
  exclude_closing?: boolean;
}

export const accountingReportsBalancesAction = defineAction<
  ReportBalancesInput,
  ReportBalancesOutput
>({
  name: 'accounting.reports.balances',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'Generate branch trial balance across all chart accounts',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      as_of_date: { type: 'string' },
      include_closing: { type: 'boolean' },
      exclude_closing: { type: 'boolean' },
    },
    required: ['branch_id'],
    additionalProperties: false,
  },
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.reports.balances');
    const asOfDate = optionalString(obj, 'as_of_date');
    const hasInclude = 'include_closing' in obj && obj['include_closing'] !== undefined;
    const includeClosing = hasInclude ? optionalBoolean(obj, 'include_closing') : true;
    const excludeClosing = optionalBoolean(obj, 'exclude_closing');
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.reports.balances'),
      as_of_date: asOfDate ? parseIsoYearMonth(asOfDate).datePart : undefined,
      include_closing: includeClosing && !excludeClosing,
      exclude_closing: excludeClosing,
    };
  },
  getEntityId(input) {
    return input.branch_id;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);
    const includeClosingBit = input.include_closing === false || input.exclude_closing === true ? 0 : 1;
    const v26 = isV26SchemaApplied(ctx.db);

    const rows = ctx.db
      .prepare(
        v26
          ? `SELECT a.id AS account_id,
                    a.code,
                    a.name,
                    a.account_type,
                    a.system_role,
                    a.parent_account_id,
                    a.is_group,
                    COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_piasters ELSE 0 END), 0) AS total_debit_piasters,
                    COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_piasters ELSE 0 END), 0) AS total_credit_piasters
             FROM accounts a
             LEFT JOIN journal_lines jl ON jl.account_id = a.id
             LEFT JOIN journal_entries je
               ON je.id = jl.journal_entry_id
              AND je.branch_id = ?
              AND (? IS NULL OR je.entry_date <= ?)
              AND (? = 1 OR COALESCE(je.reference_type, '') NOT IN ('period_close', 'period_closing_voucher', 'period_close_reversal', 'period_closing_voucher_reversal'))
             WHERE a.is_group = 0
             GROUP BY a.id, a.code, a.name, a.account_type, a.system_role, a.parent_account_id, a.is_group
             ORDER BY a.code ASC`
          : `SELECT a.id AS account_id,
                    a.code,
                    a.name,
                    a.account_type,
                    a.system_role,
                    COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_piasters ELSE 0 END), 0) AS total_debit_piasters,
                    COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_piasters ELSE 0 END), 0) AS total_credit_piasters
             FROM accounts a
             LEFT JOIN journal_lines jl ON jl.account_id = a.id
             LEFT JOIN journal_entries je
               ON je.id = jl.journal_entry_id
              AND je.branch_id = ?
              AND (? IS NULL OR je.entry_date <= ?)
              AND (? = 1 OR COALESCE(je.reference_type, '') <> 'period_close')
             GROUP BY a.id, a.code, a.name, a.account_type, a.system_role
             ORDER BY a.code ASC`,
      )
      .all(
        input.branch_id,
        input.as_of_date ?? null,
        input.as_of_date ?? null,
        includeClosingBit,
      ) as Array<{
      account_id: string;
      code: string;
      name: string;
      account_type: AccountType;
      system_role: string | null;
      parent_account_id?: string | null;
      is_group?: 0 | 1;
      total_debit_piasters: number;
      total_credit_piasters: number;
    }>;

    let totalDebits = 0;
    let totalCredits = 0;
    let trialBalanceDebit = 0;
    let trialBalanceCredit = 0;

    const accounts: AccountBalanceLine[] = rows.map((row) => {
      const debit = Number(row.total_debit_piasters);
      const credit = Number(row.total_credit_piasters);
      totalDebits += debit;
      totalCredits += credit;

      const isNormalDebit = row.account_type === 'asset' || row.account_type === 'expense';
      const netSigned = debit - credit;
      const netBalance = isNormalDebit ? netSigned : credit - debit;
      const debitBalance = netSigned > 0 ? netSigned : 0;
      const creditBalance = netSigned < 0 ? -netSigned : 0;

      trialBalanceDebit += debitBalance;
      trialBalanceCredit += creditBalance;

      return {
        account_id: row.account_id,
        code: row.code,
        name: row.name,
        account_type: row.account_type,
        system_role: row.system_role,
        ...(v26
          ? {
              parent_account_id: row.parent_account_id ?? null,
              is_group: row.is_group ?? 0,
            }
          : {}),
        total_debit_piasters: debit,
        total_credit_piasters: credit,
        net_balance_piasters: netBalance,
        debit_balance_piasters: debitBalance,
        credit_balance_piasters: creditBalance,
      };
    });

    return {
      branch_id: input.branch_id,
      as_of_date: input.as_of_date ?? null,
      accounts,
      total_debits_piasters: totalDebits,
      total_credits_piasters: totalCredits,
      trial_balance_debit_piasters: trialBalanceDebit,
      trial_balance_credit_piasters: trialBalanceCredit,
      is_balanced: totalDebits === totalCredits && trialBalanceDebit === trialBalanceCredit,
    };
  },
});

// ============================================================
// #39 accounting.reports.dailyProfitLoss & accounting.reports.pnl
// ============================================================
export interface ReportDailyProfitLossInput {
  branch_id: string;
  from_date: string;
  to_date: string;
  cost_center_id?: string;
}

export interface DailyProfitLossRow {
  entry_date: string;
  revenue_piasters: number;
  expense_piasters: number;
  net_profit_piasters: number;
}

export interface ReportDailyProfitLossOutput {
  branch_id: string;
  from_date: string;
  to_date: string;
  cost_center_id?: string | null;
  total_revenue_piasters: number;
  total_expense_piasters: number;
  cogs_piasters: number;
  net_profit_piasters: number;
  days: DailyProfitLossRow[];
}

function expandCostCenterSubtreeIds(db: DatabaseSync, rootCostCenterId: string): string[] {
  const root = db
    .prepare('SELECT id FROM cost_centers WHERE id = ?')
    .get(rootCostCenterId) as { id: string } | undefined;
  if (!root) {
    throw new Error(`COST_CENTER_NOT_FOUND: '${rootCostCenterId}'`);
  }
  const allRows = db
    .prepare('SELECT id, parent_cost_center_id FROM cost_centers')
    .all() as Array<{ id: string; parent_cost_center_id: string | null }>;

  const childrenByParent = new Map<string, string[]>();
  for (const row of allRows) {
    if (row.parent_cost_center_id) {
      const list = childrenByParent.get(row.parent_cost_center_id) ?? [];
      list.push(row.id);
      childrenByParent.set(row.parent_cost_center_id, list);
    }
  }

  const visited = new Set<string>([root.id]);
  const queue: string[] = [root.id];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return Array.from(visited);
}

function executeProfitLossQuery(
  ctx: ActionTransactionContext,
  input: ReportDailyProfitLossInput,
): ReportDailyProfitLossOutput {
  verifyAccountingChartIntegrity(ctx.db);
  const v26 = isV26SchemaApplied(ctx.db);

  let costCenterIds: string[] | null = null;
  if (input.cost_center_id && v26) {
    costCenterIds = expandCostCenterSubtreeIds(ctx.db, input.cost_center_id);
  }

  const ccFilterSql =
    costCenterIds && costCenterIds.length > 0
      ? ` AND jl.cost_center_id IN (${costCenterIds.map(() => '?').join(', ')})`
      : '';

  const queryParams: Array<string | number> = [
    input.branch_id,
    input.from_date,
    input.to_date,
    ...(costCenterIds ?? []),
  ];

  const rows = ctx.db
    .prepare(
      `SELECT je.entry_date,
              a.account_type,
              a.system_role,
              SUM(jl.debit_piasters) AS sum_debit,
              SUM(jl.credit_piasters) AS sum_credit
       FROM journal_entries je
       JOIN journal_lines jl ON jl.journal_entry_id = je.id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.branch_id = ?
         AND je.entry_date >= ?
         AND je.entry_date <= ?
         AND a.account_type IN ('revenue', 'expense')
         AND COALESCE(je.reference_type, '') NOT IN ('period_close', 'period_closing_voucher', 'period_close_reversal', 'period_closing_voucher_reversal')${ccFilterSql}
       GROUP BY je.entry_date, a.account_type, a.system_role
       ORDER BY je.entry_date ASC`,
    )
    .all(...queryParams) as Array<{
    entry_date: string;
    account_type: 'revenue' | 'expense';
    system_role: string | null;
    sum_debit: number;
    sum_credit: number;
  }>;

  let totalRevenue = 0;
  let totalExpense = 0;
  let cogsPiasters = 0;
  const byDay = new Map<string, { revenue: number; expense: number }>();

  for (const row of rows) {
    const bucket = byDay.get(row.entry_date) ?? { revenue: 0, expense: 0 };
    const debit = Number(row.sum_debit);
    const credit = Number(row.sum_credit);

    if (row.account_type === 'revenue') {
      const netRev = credit - debit;
      totalRevenue += netRev;
      bucket.revenue += netRev;
    } else {
      const netExp = debit - credit;
      totalExpense += netExp;
      bucket.expense += netExp;
      if (row.system_role === 'cogs_food_cost') {
        cogsPiasters += netExp;
      }
    }
    byDay.set(row.entry_date, bucket);
  }

  const days: DailyProfitLossRow[] = [...byDay.entries()].map(([entryDate, vals]) => ({
    entry_date: entryDate,
    revenue_piasters: vals.revenue,
    expense_piasters: vals.expense,
    net_profit_piasters: vals.revenue - vals.expense,
  }));

  return {
    branch_id: input.branch_id,
    from_date: input.from_date,
    to_date: input.to_date,
    ...(input.cost_center_id ? { cost_center_id: input.cost_center_id } : {}),
    total_revenue_piasters: totalRevenue,
    total_expense_piasters: totalExpense,
    cogs_piasters: cogsPiasters,
    net_profit_piasters: totalRevenue - totalExpense,
    days,
  };
}

export const accountingReportsDailyProfitLossAction = defineAction<
  ReportDailyProfitLossInput,
  ReportDailyProfitLossOutput
>({
  name: 'accounting.reports.dailyProfitLoss',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description:
    'Calculate daily and period profit & loss statement from posted journal lines (supports optional cost_center_id subtree filter)',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.reports.dailyProfitLoss');
    const fromDate = parseIsoYearMonth(
      requireString(obj, 'from_date', 'accounting.reports.dailyProfitLoss'),
    ).datePart;
    const toDate = parseIsoYearMonth(
      requireString(obj, 'to_date', 'accounting.reports.dailyProfitLoss'),
    ).datePart;
    if (fromDate > toDate) {
      throw new Error('from_date must be <= to_date');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.reports.dailyProfitLoss'),
      from_date: fromDate,
      to_date: toDate,
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(input) {
    return input.branch_id;
  },
  handler(ctx, input) {
    return executeProfitLossQuery(ctx, input);
  },
});

export const accountingReportsPnlAction = defineAction<
  ReportDailyProfitLossInput,
  ReportDailyProfitLossOutput
>({
  name: 'accounting.reports.pnl',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description:
    'Profit & Loss statement from posted journal lines with optional cost_center_id (including child cost centers when a group is passed)',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.reports.pnl');
    const todayStr = todayIsoDate();
    const monthStartStr = `${todayStr.slice(0, 7)}-01`;
    const fromDate = parseIsoYearMonth(optionalString(obj, 'from_date') ?? monthStartStr).datePart;
    const toDate = parseIsoYearMonth(optionalString(obj, 'to_date') ?? todayStr).datePart;
    if (fromDate > toDate) {
      throw new Error('from_date must be <= to_date');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.reports.pnl'),
      from_date: fromDate,
      to_date: toDate,
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(input) {
    return input.branch_id;
  },
  handler(ctx, input) {
    return executeProfitLossQuery(ctx, input);
  },
});

// ============================================================
// #40 accounting.reports.vat
// ============================================================
export interface ReportVatInput {
  branch_id: string;
  year: number;
  month: number;
}

export interface ReportVatOutput {
  branch_id: string;
  year: number;
  month: number;
  period_id: string | null;
  vat_output_credit_piasters: number;
  vat_output_debit_piasters: number;
  net_vat_output_piasters: number;
  vat_input_debit_piasters: number;
  vat_input_credit_piasters: number;
  net_vat_input_piasters: number;
  net_vat_payable_piasters: number;
  taxable_revenue_piasters: number;
  journal_entry_count: number;
}

export const accountingReportsVatAction = defineAction<ReportVatInput, ReportVatOutput>({
  name: 'accounting.reports.vat',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description: 'Calculate monthly VAT output, VAT input, and net VAT payable from journal lines',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      year: { type: 'integer' },
      month: { type: 'integer' },
    },
    required: ['branch_id'],
    additionalProperties: false,
  },
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'accounting_period',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.reports.vat');
    const now = new Date();
    const year = optionalInt(obj, 'year') ?? now.getUTCFullYear();
    const month = optionalInt(obj, 'month') ?? now.getUTCMonth() + 1;
    if (year < 2020) {
      throw new Error('accounting.reports.vat.year must be >= 2020');
    }
    if (month < 1 || month > 12) {
      throw new Error('accounting.reports.vat.month must be between 1 and 12');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.reports.vat'),
      year,
      month,
    };
  },
  getEntityId(input) {
    return `${input.branch_id}_${input.year}_${String(input.month).padStart(2, '0')}`;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);

    const periodRow = ctx.db
      .prepare(
        `SELECT id
         FROM accounting_periods
         WHERE branch_id = ? AND year = ? AND month = ?`,
      )
      .get(input.branch_id, input.year, input.month) as { id: string } | undefined;

    const ymPrefix = `${String(input.year)}-${String(input.month).padStart(2, '0')}`;

    const rows = ctx.db
      .prepare(
        `SELECT a.system_role,
                COUNT(DISTINCT je.id) AS entry_cnt,
                COALESCE(SUM(jl.debit_piasters), 0) AS sum_debit,
                COALESCE(SUM(jl.credit_piasters), 0) AS sum_credit
         FROM journal_entries je
         JOIN accounting_periods ap ON ap.id = je.period_id
         JOIN journal_lines jl ON jl.journal_entry_id = je.id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.branch_id = ?
           AND COALESCE(je.reference_type, '') NOT IN ('period_close', 'period_closing_voucher', 'period_close_reversal', 'period_closing_voucher_reversal')
           AND (
             CASE
               WHEN length(COALESCE(je.entry_date, '')) >= 7 THEN substr(je.entry_date, 1, 7) = ?
               ELSE (ap.year = ? AND ap.month = ?)
             END
           )
         GROUP BY a.system_role`,
      )
      .all(input.branch_id, ymPrefix, input.year, input.month) as Array<{
      system_role: string | null;
      entry_cnt: number;
      sum_debit: number;
      sum_credit: number;
    }>;

    const entryCountRow = ctx.db
      .prepare(
        `SELECT COUNT(DISTINCT je.id) AS cnt
         FROM journal_entries je
         JOIN accounting_periods ap ON ap.id = je.period_id
         WHERE je.branch_id = ?
           AND COALESCE(je.reference_type, '') NOT IN ('period_close', 'period_closing_voucher', 'period_close_reversal', 'period_closing_voucher_reversal')
           AND (
             CASE
               WHEN length(COALESCE(je.entry_date, '')) >= 7 THEN substr(je.entry_date, 1, 7) = ?
               ELSE (ap.year = ? AND ap.month = ?)
             END
           )`,
      )
      .get(input.branch_id, ymPrefix, input.year, input.month) as { cnt: number } | undefined;

    let vatOutputCredit = 0;
    let vatOutputDebit = 0;
    let vatInputDebit = 0;
    let vatInputCredit = 0;
    let taxableRevenue = 0;

    for (const row of rows) {
      const debit = Number(row.sum_debit);
      const credit = Number(row.sum_credit);

      if (row.system_role === 'vat_output_payable') {
        vatOutputCredit += credit;
        vatOutputDebit += debit;
      } else if (row.system_role === 'vat_input_receivable') {
        vatInputDebit += debit;
        vatInputCredit += credit;
      } else if (
        row.system_role === 'sales_revenue_dine_in' ||
        row.system_role === 'sales_revenue_takeaway' ||
        row.system_role === 'sales_revenue_delivery' ||
        row.system_role === 'sales_revenue_aggregator' ||
        row.system_role === 'service_charge_revenue'
      ) {
        taxableRevenue += credit - debit;
      } else if (row.system_role === 'discounts_allowed') {
        taxableRevenue -= debit - credit;
      }
    }

    const netVatOutput = vatOutputCredit - vatOutputDebit;
    const netVatInput = vatInputDebit - vatInputCredit;

    return {
      branch_id: input.branch_id,
      year: input.year,
      month: input.month,
      period_id: periodRow?.id ?? null,
      vat_output_credit_piasters: vatOutputCredit,
      vat_output_debit_piasters: vatOutputDebit,
      net_vat_output_piasters: netVatOutput,
      vat_input_debit_piasters: vatInputDebit,
      vat_input_credit_piasters: vatInputCredit,
      net_vat_input_piasters: netVatInput,
      net_vat_payable_piasters: netVatOutput - netVatInput,
      taxable_revenue_piasters: taxableRevenue,
      journal_entry_count: Number(entryCountRow?.cnt ?? 0),
    };
  },
});

// ============================================================
// #41 accounting.reports.dailyExport
// ============================================================
export type DailyExportFormat = 'csv' | 'xlsx';

export interface ReportDailyExportInput {
  branch_id: string;
  from_date: string;
  to_date: string;
  format: DailyExportFormat;
  output_path?: string;
}

export interface ExportedJournalLineRow {
  entry_date: string;
  entry_number: string;
  journal_entry_id: string;
  period_id: string;
  description: string;
  reference_type: string;
  reference_id: string;
  account_code: string;
  account_name: string;
  system_role: string;
  debit_piasters: number;
  credit_piasters: number;
  memo: string;
}

export interface ReportDailyExportOutput {
  branch_id: string;
  from_date: string;
  to_date: string;
  format: DailyExportFormat;
  file_path: string;
  byte_length: number;
  row_count: number;
  total_debit_piasters: number;
  total_credit_piasters: number;
  rows: ExportedJournalLineRow[];
}

export const DAILY_EXPORT_HEADERS = [
  'entry_date',
  'entry_number',
  'journal_entry_id',
  'period_id',
  'description',
  'reference_type',
  'reference_id',
  'account_code',
  'account_name',
  'system_role',
  'debit_piasters',
  'credit_piasters',
  'memo',
] as const;

export const accountingReportsDailyExportAction = defineAction<
  ReportDailyExportInput,
  ReportDailyExportOutput
>({
  name: 'accounting.reports.dailyExport',
  module: 'accounting',
  permissionCode: 'accounting.reports.export',
  description: 'Export daily/range journal ledger to 100% offline RFC 4180 CSV or OOXML XLSX file',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.reports.dailyExport');
    const fromDate = parseIsoYearMonth(
      requireString(obj, 'from_date', 'accounting.reports.dailyExport'),
    ).datePart;
    const toDate = parseIsoYearMonth(
      requireString(obj, 'to_date', 'accounting.reports.dailyExport'),
    ).datePart;
    if (fromDate > toDate) {
      throw new Error('from_date must be <= to_date');
    }
    const format = requireString(obj, 'format', 'accounting.reports.dailyExport');
    if (format !== 'csv' && format !== 'xlsx') {
      throw new Error(`accounting.reports.dailyExport.format must be 'csv' or 'xlsx', got '${format}'`);
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.reports.dailyExport'),
      from_date: fromDate,
      to_date: toDate,
      format,
      output_path: optionalString(obj, 'output_path'),
    };
  },
  getEntityId(input) {
    return `${input.branch_id}_${input.from_date}_${input.to_date}`;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);

    const dbRows = ctx.db
      .prepare(
        `SELECT je.entry_date,
                je.entry_number,
                je.id AS journal_entry_id,
                je.period_id,
                je.description,
                COALESCE(je.reference_type, '') AS reference_type,
                COALESCE(je.reference_id, '') AS reference_id,
                a.code AS account_code,
                a.name AS account_name,
                COALESCE(a.system_role, '') AS system_role,
                jl.debit_piasters,
                jl.credit_piasters,
                COALESCE(jl.memo, '') AS memo
         FROM journal_entries je
         JOIN journal_lines jl ON jl.journal_entry_id = je.id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.branch_id = ?
           AND je.entry_date >= ?
           AND je.entry_date <= ?
         ORDER BY je.entry_date ASC, je.entry_number ASC, jl.rowid ASC`,
      )
      .all(input.branch_id, input.from_date, input.to_date) as Array<{
      entry_date: string;
      entry_number: string;
      journal_entry_id: string;
      period_id: string;
      description: string;
      reference_type: string;
      reference_id: string;
      account_code: string;
      account_name: string;
      system_role: string;
      debit_piasters: number;
      credit_piasters: number;
      memo: string;
    }>;

    let totalDebit = 0;
    let totalCredit = 0;

    const rows: ExportedJournalLineRow[] = dbRows.map((row) => {
      const debit = Number(row.debit_piasters);
      const credit = Number(row.credit_piasters);
      totalDebit += debit;
      totalCredit += credit;
      return {
        ...row,
        debit_piasters: debit,
        credit_piasters: credit,
      };
    });

    const tableRows: DailyExportCellValue[][] = rows.map((row) => [
      row.entry_date,
      row.entry_number,
      row.journal_entry_id,
      row.period_id,
      row.description,
      row.reference_type,
      row.reference_id,
      row.account_code,
      row.account_name,
      row.system_role,
      row.debit_piasters,
      row.credit_piasters,
      row.memo,
    ]);

    const allowedExportRoots = [
      process.env['NEXCORE_EXPORTS_DIR'] ?? path.join(os.homedir(), '.nexcore', 'exports'),
      os.tmpdir(),
    ];
    const defaultExportPath = path.join(
      os.tmpdir(),
      `nexcore-daily-export-${input.branch_id}-${input.from_date}-to-${input.to_date}.${input.format}`,
    );
    const filePath = input.output_path
      ? assertPathWithinAllowedRoots(input.output_path, allowedExportRoots, {
          label: 'accounting.reports.dailyExport.output_path',
          allowedExtensions: [`.${input.format}`],
        })
      : defaultExportPath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    let payloadBuffer: Buffer;
    if (input.format === 'csv') {
      payloadBuffer = Buffer.from(buildCsvContent(DAILY_EXPORT_HEADERS, tableRows), 'utf8');
    } else {
      payloadBuffer = buildXlsxBuffer('Daily Ledger', DAILY_EXPORT_HEADERS, tableRows);
    }
    fs.writeFileSync(filePath, payloadBuffer);

    return {
      branch_id: input.branch_id,
      from_date: input.from_date,
      to_date: input.to_date,
      format: input.format,
      file_path: filePath,
      byte_length: payloadBuffer.length,
      row_count: rows.length,
      total_debit_piasters: totalDebit,
      total_credit_piasters: totalCredit,
      rows,
    };
  },
});

export interface AccountingOverviewInput {
  branch_id: string;
  from_date: string;
  to_date: string;
  year: number;
  month: number;
}

export interface AccountingOverviewOutput {
  branch_id: string;
  from_date: string;
  to_date: string;
  year: number;
  month: number;
  balances: ReportBalancesOutput;
  pnl: ReportDailyProfitLossOutput;
  vat: ReportVatOutput;
  expenses: Array<Record<string, unknown>>;
  periods: Array<Record<string, unknown>>;
  journal_entries: Array<Record<string, unknown>>;
  payment_breakdown: Array<{ payment_method: string; total_piasters: number }>;
  cash_and_custody_accounts: AccountRow[];
  operational_day_cutoff_time: string;
}

export const accountingOverviewReadAction = defineAction<
  AccountingOverviewInput,
  AccountingOverviewOutput
>({
  name: 'accounting.overview.read',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  description:
    'Returns the complete branch accounting overview (trial balance, P&L, VAT, expenses, periods, journal entries, and payment breakdown).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.overview.read');
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const monthStartStr = `${todayStr.slice(0, 7)}-01`;
    const fromDate = parseIsoYearMonth(optionalString(obj, 'from_date') ?? monthStartStr).datePart;
    const toDate = parseIsoYearMonth(optionalString(obj, 'to_date') ?? todayStr).datePart;
    if (fromDate > toDate) {
      throw new Error('from_date must be <= to_date');
    }
    const year = optionalInt(obj, 'year') ?? now.getUTCFullYear();
    const month = optionalInt(obj, 'month') ?? now.getUTCMonth() + 1;
    if (year < 2020) {
      throw new Error('accounting.overview.read.year must be >= 2020');
    }
    if (month < 1 || month > 12) {
      throw new Error('accounting.overview.read.month must be between 1 and 12');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'accounting.overview.read'),
      from_date: fromDate,
      to_date: toDate,
      year,
      month,
    };
  },
  getEntityId: (input) => input.branch_id,
  handler(ctx, input) {
    const balances = accountingReportsBalancesAction.definition.handler(ctx, {
      branch_id: input.branch_id,
    });
    const pnl = accountingReportsDailyProfitLossAction.definition.handler(ctx, {
      branch_id: input.branch_id,
      from_date: input.from_date,
      to_date: input.to_date,
    });
    const vat = accountingReportsVatAction.definition.handler(ctx, {
      branch_id: input.branch_id,
      year: input.year,
      month: input.month,
    });

    const v26Overview = isV26SchemaApplied(ctx.db);
    const expenses = ctx.db
      .prepare(
        `SELECT e.id, e.category_id, ec.name AS category_name, e.amount_piasters,
                e.paid_from_account_role, e.notes, e.journal_entry_id, e.created_at,${
                  v26Overview ? '\n                e.docstatus, e.reversal_journal_entry_id,' : ''
                }
                u.name AS created_by_name, app.name AS approved_by_name
         FROM expenses e
         JOIN expense_categories ec ON ec.id = e.category_id
         LEFT JOIN users u ON u.id = e.created_by
         LEFT JOIN users app ON app.id = e.approved_by_user_id
         WHERE e.branch_id = ?
         ORDER BY e.created_at DESC
         LIMIT 100`,
      )
      .all(input.branch_id) as unknown as Array<Record<string, unknown>>;

    const periods = ctx.db
      .prepare(
        `SELECT id, year, month, status, closed_at
         FROM accounting_periods
         WHERE branch_id = ?
         ORDER BY year DESC, month DESC`,
      )
      .all(input.branch_id) as unknown as Array<Record<string, unknown>>;

    const journalHeaders = ctx.db
      .prepare(
        `SELECT id, entry_number, entry_date, description, reference_type, reference_id, created_at
         FROM journal_entries
         WHERE branch_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 30`,
      )
      .all(input.branch_id) as unknown as Array<Record<string, unknown>>;

    const jlStmt = ctx.db.prepare(
      `SELECT jl.id, jl.account_id, a.code AS account_code, a.name AS account_name,
              jl.debit_piasters, jl.credit_piasters, jl.memo
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.journal_entry_id = ?
       ORDER BY jl.rowid ASC`,
    );

    const journalEntries = journalHeaders.map((je) => ({
      ...je,
      lines: jlStmt.all(String(je['id'])),
    }));

    const paymentBreakdown = ctx.db
      .prepare(
        `SELECT op.payment_method, COALESCE(SUM(op.amount_piasters), 0) AS total_piasters
         FROM order_payments op
         JOIN orders o ON o.id = op.order_id
         WHERE o.branch_id = ? AND op.payment_kind = 'sale' AND o.status IN ('completed', 'out_with_courier')
         GROUP BY op.payment_method`,
      )
      .all(input.branch_id) as unknown as Array<{ payment_method: string; total_piasters: number }>;

    const cashAndCustodyAccounts = listSelectableCashOrCustodyAccounts(ctx.db);
    let operationalCutoff = '00:00';
    if (isV27SchemaApplied(ctx.db)) {
      const branchRow = ctx.db
        .prepare('SELECT operational_day_cutoff_time FROM branches WHERE id = ?')
        .get(input.branch_id) as { operational_day_cutoff_time: string } | undefined;
      if (branchRow?.operational_day_cutoff_time) {
        operationalCutoff = branchRow.operational_day_cutoff_time;
      }
    }

    return {
      branch_id: input.branch_id,
      from_date: input.from_date,
      to_date: input.to_date,
      year: input.year,
      month: input.month,
      balances,
      pnl,
      vat,
      expenses,
      periods,
      journal_entries: journalEntries,
      payment_breakdown: paymentBreakdown,
      cash_and_custody_accounts: cashAndCustodyAccounts,
      operational_day_cutoff_time: operationalCutoff,
    };
  },
});
