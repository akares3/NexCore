import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isV26SchemaApplied, verifyBootGuard } from '@nexcore/database';

export type InventorySubledgerEntityType =
  | 'supplier'
  | 'customer'
  | 'courier'
  | 'employee'
  | 'bank'
  | 'tax_authority';

export interface InventoryJournalLineInput {
  account_id?: string;
  system_role?: string;
  subledger_entity_type?: InventorySubledgerEntityType | null;
  subledger_entity_id?: string | null;
  cost_center_id?: string | null;
  debit_piasters: number;
  credit_piasters: number;
  memo?: string | null;
}

export interface InventoryPostedJournalResult {
  journal_entry_id: string;
  entry_number: string;
  branch_id: string;
  period_id: string;
  entry_date: string;
  total_debit_piasters: number;
  total_credit_piasters: number;
  line_count: number;
}

function parseIsoYearMonth(entryDate: string): { year: number; month: number; datePart: string } {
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
 * Verifies that the monthly accounting period for (branchId, entryDate) is not closed.
 * Prevents inserting or reversing stock movements into a closed accounting period.
 */
export function assertInventoryPeriodOpen(
  db: DatabaseSync,
  branchId: string,
  entryDate: string,
): void {
  const { year, month } = parseIsoYearMonth(entryDate);
  const existing = db
    .prepare(
      `SELECT id, status
       FROM accounting_periods
       WHERE branch_id = ? AND year = ? AND month = ?`,
    )
    .get(branchId, year, month) as unknown as { id: string; status: 'open' | 'closed' } | undefined;

  if (existing && existing.status === 'closed') {
    throw new Error(
      `CLOSED_ACCOUNTING_PERIOD: cannot record or reverse stock movement in closed accounting period ${year}-${String(month).padStart(2, '0')} (${existing.id})`,
    );
  }
}

/**
 * Resolves the monthly accounting_periods row for (branchId, year, month), creating an 'open' row
 * if missing. Preserves any existing 'closed' row so trg_journal_entries_closed_period rejects posts.
 */
export function resolvePeriodIdForInventoryEntry(
  db: DatabaseSync,
  branchId: string,
  entryDate: string,
): string {
  const { year, month } = parseIsoYearMonth(entryDate);
  const existing = db
    .prepare(
      `SELECT id
       FROM accounting_periods
       WHERE branch_id = ? AND year = ? AND month = ?`,
    )
    .get(branchId, year, month) as unknown as { id: string } | undefined;

  if (existing) {
    return existing.id;
  }

  const periodId = `period_${branchId}_${String(year)}_${String(month).padStart(2, '0')}`;
  db.prepare(
    `INSERT INTO accounting_periods (id, branch_id, year, month, status, closed_at, closed_by)
     VALUES (?, ?, ?, ?, 'open', NULL, NULL)`,
  ).run(periodId, branchId, year, month);

  return periodId;
}

/**
 * Resolves the active default non-group cost center for a branch when v2.6 schema is applied.
 */
export function resolveDefaultInventoryCostCenterId(
  db: DatabaseSync,
  branchId: string,
): string | null {
  if (!isV26SchemaApplied(db)) {
    return null;
  }
  const row = db
    .prepare(
      `SELECT id
       FROM cost_centers
       WHERE branch_id = ? AND is_default = 1 AND is_active = 1 AND is_group = 0
       LIMIT 1`,
    )
    .get(branchId) as unknown as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * Validates that an explicitly supplied cost_center_id exists, is active, and is not a group node.
 */
export function validateInventoryCostCenterId(db: DatabaseSync, costCenterId: string): string {
  const trimmed = costCenterId.trim();
  if (!trimmed) {
    throw new Error('INVALID_COST_CENTER_ID: cost_center_id must be a non-empty string');
  }
  if (!isV26SchemaApplied(db)) {
    return trimmed;
  }
  const row = db
    .prepare('SELECT id, is_group, is_active FROM cost_centers WHERE id = ?')
    .get(trimmed) as unknown as { id: string; is_group: number; is_active: number } | undefined;
  if (!row || row.is_active !== 1) {
    throw new Error(`COST_CENTER_NOT_FOUND_OR_INACTIVE: '${trimmed}'`);
  }
  if (row.is_group === 1) {
    throw new Error(
      `GROUP_COST_CENTER_POSTING_FORBIDDEN: cannot post directly to group cost center '${row.id}'`,
    );
  }
  return row.id;
}

function resolveActiveAccountId(
  db: DatabaseSync,
  line: InventoryJournalLineInput,
  idx: number,
  v26Applied: boolean,
): string {
  if (line.account_id) {
    if (v26Applied) {
      const row = db
        .prepare('SELECT id, is_active, is_group FROM accounts WHERE id = ?')
        .get(line.account_id) as unknown as
        | { id: string; is_active: number; is_group: number }
        | undefined;
      if (!row || row.is_active !== 1) {
        throw new Error(`ACCOUNT_NOT_FOUND_OR_INACTIVE: id='${line.account_id}'`);
      }
      if (row.is_group === 1) {
        throw new Error(
          `GROUP_ACCOUNT_POSTING_FORBIDDEN: cannot post directly to group account '${row.id}'`,
        );
      }
      return row.id;
    }
    const row = db
      .prepare('SELECT id, is_active FROM accounts WHERE id = ?')
      .get(line.account_id) as unknown as { id: string; is_active: number } | undefined;
    if (!row || row.is_active !== 1) {
      throw new Error(`ACCOUNT_NOT_FOUND_OR_INACTIVE: id='${line.account_id}'`);
    }
    return row.id;
  }
  if (line.system_role) {
    if (v26Applied) {
      const row = db
        .prepare('SELECT id, is_active, is_group FROM accounts WHERE system_role = ?')
        .get(line.system_role) as unknown as
        | { id: string; is_active: number; is_group: number }
        | undefined;
      if (!row || row.is_active !== 1) {
        throw new Error(`ACCOUNT_NOT_FOUND_OR_INACTIVE: system_role='${line.system_role}'`);
      }
      if (row.is_group === 1) {
        throw new Error(
          `GROUP_ACCOUNT_POSTING_FORBIDDEN: cannot post directly to group account '${row.id}'`,
        );
      }
      return row.id;
    }
    const row = db
      .prepare('SELECT id, is_active FROM accounts WHERE system_role = ?')
      .get(line.system_role) as unknown as { id: string; is_active: number } | undefined;
    if (!row || row.is_active !== 1) {
      throw new Error(`ACCOUNT_NOT_FOUND_OR_INACTIVE: system_role='${line.system_role}'`);
    }
    return row.id;
  }
  throw new Error(`line[${idx}] must specify account_id or system_role`);
}

function generateNextInventoryEntryNumber(db: DatabaseSync, datePart: string): string {
  const { year, month } = parseIsoYearMonth(datePart);
  const ym = `${String(year)}${String(month).padStart(2, '0')}`;
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM journal_entries')
    .get() as unknown as { cnt: number } | undefined;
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
 * Posts a balanced double-entry journal inside the caller's active SQLite transaction
 * without introducing cross-module cyclic package dependencies.
 */
export function postBalancedInventoryJournalEntry(
  db: DatabaseSync,
  params: {
    branchId: string;
    entryDate: string;
    description: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    createdBy: string | null;
    reversalOfEntryId?: string | null;
    lines: InventoryJournalLineInput[];
  },
): InventoryPostedJournalResult {
  verifyBootGuard(db);

  const branchRow = db
    .prepare('SELECT id FROM branches WHERE id = ?')
    .get(params.branchId) as unknown as { id: string } | undefined;
  if (!branchRow) {
    throw new Error(`BRANCH_NOT_FOUND: '${params.branchId}'`);
  }

  const { datePart } = parseIsoYearMonth(params.entryDate);
  const periodId = resolvePeriodIdForInventoryEntry(db, params.branchId, datePart);

  if (params.lines.length < 2) {
    throw new Error('JOURNAL_REQUIRES_AT_LEAST_TWO_LINES');
  }

  const v26Applied = isV26SchemaApplied(db);
  const defaultBranchCostCenterId = v26Applied
    ? resolveDefaultInventoryCostCenterId(db, params.branchId)
    : null;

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

    const accountId = resolveActiveAccountId(db, line, idx, v26Applied);
    let costCenterId: string | null = null;
    if (v26Applied) {
      if (typeof line.cost_center_id === 'string' && line.cost_center_id.trim().length > 0) {
        costCenterId = validateInventoryCostCenterId(db, line.cost_center_id);
      } else {
        costCenterId = defaultBranchCostCenterId;
      }
    }

    totalDebit += line.debit_piasters;
    totalCredit += line.credit_piasters;

    return {
      accountId,
      subledgerEntityType: line.subledger_entity_type ?? null,
      subledgerEntityId: line.subledger_entity_id ?? null,
      costCenterId,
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
  const entryNumber = generateNextInventoryEntryNumber(db, datePart);
  const createdAt = new Date().toISOString();

  // Triggers trg_journal_entries_closed_period if the period status is 'closed'.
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
    params.referenceType,
    params.referenceId,
    params.reversalOfEntryId ?? null,
    params.idempotencyKey,
    params.createdBy ?? 'user_owner_default',
    createdAt,
  );

  if (v26Applied) {
    const insertLineStmt = db.prepare(
      `INSERT INTO journal_lines (
        id, journal_entry_id, account_id, subledger_entity_type, subledger_entity_id,
        cost_center_id, debit_piasters, credit_piasters, memo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const resolved of resolvedLines) {
      insertLineStmt.run(
        `jl_${crypto.randomUUID()}`,
        journalEntryId,
        resolved.accountId,
        resolved.subledgerEntityType,
        resolved.subledgerEntityId,
        resolved.costCenterId,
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

/**
 * Posts an exact immutable mirror reversal journal entry (swapping debit <-> credit)
 * linked via `reversal_of_entry_id` without modifying any append-only ledger rows.
 */
export function postInventoryJournalReversal(
  db: DatabaseSync,
  params: {
    originalJournalEntryId: string;
    branchId: string;
    entryDate: string;
    description: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    createdBy: string | null;
  },
): InventoryPostedJournalResult {
  const v26Applied = isV26SchemaApplied(db);
  const originalLines = v26Applied
    ? (db
        .prepare(
          `SELECT account_id, subledger_entity_type, subledger_entity_id,
                  cost_center_id, debit_piasters, credit_piasters, memo
           FROM journal_lines
           WHERE journal_entry_id = ?
           ORDER BY rowid ASC`,
        )
        .all(params.originalJournalEntryId) as unknown as Array<{
        account_id: string;
        subledger_entity_type: InventorySubledgerEntityType | null;
        subledger_entity_id: string | null;
        cost_center_id: string | null;
        debit_piasters: number;
        credit_piasters: number;
        memo: string | null;
      }>)
    : (db
        .prepare(
          `SELECT account_id, subledger_entity_type, subledger_entity_id,
                  debit_piasters, credit_piasters, memo
           FROM journal_lines
           WHERE journal_entry_id = ?
           ORDER BY rowid ASC`,
        )
        .all(params.originalJournalEntryId) as unknown as Array<{
        account_id: string;
        subledger_entity_type: InventorySubledgerEntityType | null;
        subledger_entity_id: string | null;
        cost_center_id?: string | null;
        debit_piasters: number;
        credit_piasters: number;
        memo: string | null;
      }>);

  if (originalLines.length < 2) {
    throw new Error(
      `ORIGINAL_JOURNAL_NOT_FOUND_OR_EMPTY: '${params.originalJournalEntryId}'`,
    );
  }

  const reversalLines: InventoryJournalLineInput[] = originalLines.map((line) => ({
    account_id: line.account_id,
    subledger_entity_type: line.subledger_entity_type,
    subledger_entity_id: line.subledger_entity_id,
    cost_center_id: line.cost_center_id ?? null,
    debit_piasters: Number(line.credit_piasters),
    credit_piasters: Number(line.debit_piasters),
    memo: line.memo ? `عكس: ${line.memo}` : params.description,
  }));

  return postBalancedInventoryJournalEntry(db, {
    branchId: params.branchId,
    entryDate: params.entryDate,
    description: params.description,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    idempotencyKey: params.idempotencyKey,
    createdBy: params.createdBy,
    reversalOfEntryId: params.originalJournalEntryId,
    lines: reversalLines,
  });
}
