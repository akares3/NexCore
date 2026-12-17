import { defineAction, executeRegisteredAction } from '@nexcore/core';

export const PREVIEWABLE_LEDGER_ACTIONS = [
  'accounting.journal.post',
  'accounting.expense.record',
  'accounting.backofficeExpense.create',
  'accounting.supplierBill.create',
  'accounting.safe.transfer',
  'inventory.purchase.recordWithGl',
  'inventory.stock.reconcile',
  'inventory.transfer.dispatch',
  'inventory.transfer.confirmReceive',
] as const;

export type PreviewableLedgerAction = (typeof PREVIEWABLE_LEDGER_ACTIONS)[number];

const PREVIEWABLE_ACTION_SET: ReadonlySet<string> = new Set<string>(PREVIEWABLE_LEDGER_ACTIONS);

export interface LedgerPreviewInput {
  target_action: PreviewableLedgerAction;
  payload: Record<string, unknown>;
  branch_id?: string;
}

export interface LedgerPreviewJournalLine {
  account_id: string;
  account_code: string;
  account_name: string;
  debit_piasters: number;
  credit_piasters: number;
  memo: string | null;
  entry_date: string;
  description: string;
  reference_type: string;
}

export interface LedgerPreviewStockImpact {
  warehouse_id: string;
  warehouse_name: string;
  item_id: string;
  item_sku: string;
  item_name: string;
  movement_type: string;
  quantity_delta_base_units: number;
  cost_piasters_total: number;
}

export interface LedgerPreviewOutput {
  target_action: PreviewableLedgerAction;
  dry_run: true;
  journal_lines: LedgerPreviewJournalLine[];
  total_debit_piasters: number;
  total_credit_piasters: number;
  balanced: boolean;
  stock_impacts: LedgerPreviewStockImpact[];
  warnings: string[];
  action_output: unknown;
}

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function collectReferencedBranches(
  ctx: { db: Parameters<typeof accountingLedgerPreviewAction.definition.handler>[0]['db'] },
  input: LedgerPreviewInput,
): string[] {
  const branches = new Set<string>();
  if (input.branch_id) {
    branches.add(input.branch_id);
  }
  const readStr = (key: string): string | null => {
    const v = input.payload[key];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const payloadBranch = readStr('branch_id');
  if (payloadBranch) {
    branches.add(payloadBranch);
  }
  for (const whKey of ['warehouse_id', 'from_warehouse_id', 'to_warehouse_id'] as const) {
    const whId = readStr(whKey);
    if (whId) {
      const wh = ctx.db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(whId) as
        | { branch_id: string }
        | undefined;
      if (wh?.branch_id) branches.add(wh.branch_id);
    }
  }
  const invId = readStr('purchase_invoice_id');
  if (invId) {
    const inv = ctx.db.prepare('SELECT branch_id FROM purchase_invoices WHERE id = ?').get(invId) as
      | { branch_id: string }
      | undefined;
    if (inv?.branch_id) branches.add(inv.branch_id);
  }
  const transferId = readStr('transfer_id');
  if (transferId) {
    const row = ctx.db
      .prepare('SELECT branch_id, value_json FROM settings WHERE key = ?')
      .get(`stock_transfer:${transferId}`) as
      | { branch_id: string; value_json: string }
      | undefined;
    if (row) {
      branches.add(row.branch_id);
      try {
        const parsed = JSON.parse(row.value_json) as { to_branch_id?: string };
        if (typeof parsed.to_branch_id === 'string' && parsed.to_branch_id.trim()) {
          branches.add(parsed.to_branch_id.trim());
        }
      } catch {
        // ignore invalid transfer json
      }
    }
  }
  return Array.from(branches);
}

export const accountingLedgerPreviewAction = defineAction<
  LedgerPreviewInput,
  LedgerPreviewOutput
>({
  name: 'accounting.ledgerPreview',
  module: 'accounting',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['inventory.stock.read', 'inventory.purchase.create'],
  description:
    'Dry-run preview of balanced GL journal lines and stock movement deltas without mutating SQLite.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  useTransaction: false,
  entityType: 'journal_entry',
  validate(raw) {
    const obj = asRecord(raw, 'accounting.ledgerPreview');
    const targetRaw = obj['target_action'];
    if (typeof targetRaw !== 'string' || !PREVIEWABLE_ACTION_SET.has(targetRaw.trim())) {
      throw new Error(
        `INVALID_PREVIEW_TARGET: target_action must be one of ${PREVIEWABLE_LEDGER_ACTIONS.join(', ')}`,
      );
    }
    const payloadRaw = obj['payload'];
    const payload =
      typeof payloadRaw === 'object' && payloadRaw !== null && !Array.isArray(payloadRaw)
        ? (payloadRaw as Record<string, unknown>)
        : {};
    const branchId =
      typeof obj['branch_id'] === 'string' && obj['branch_id'].trim()
        ? obj['branch_id'].trim()
        : typeof payload['branch_id'] === 'string' && payload['branch_id'].trim()
          ? payload['branch_id'].trim()
          : undefined;
    return {
      target_action: targetRaw.trim() as PreviewableLedgerAction,
      payload,
      branch_id: branchId,
    };
  },
  getEntityId(input) {
    return input.target_action;
  },
  handler(ctx, input) {
    if (ctx.actorType === 'user') {
      const actorRow = ctx.db
        .prepare(
          `SELECT r.code AS role_code, u.branch_id
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ? AND u.is_active = 1`,
        )
        .get(ctx.actorId ?? '') as { role_code: string; branch_id: string | null } | undefined;

      if (!actorRow) {
        throw new Error('RBAC_DENIED: active user required for accounting.ledgerPreview');
      }
      if (
        (input.target_action === 'accounting.journal.post' ||
          input.target_action === 'accounting.safe.transfer') &&
        actorRow.role_code !== 'owner' &&
        actorRow.role_code !== 'accountant'
      ) {
        throw new Error(
          `RBAC_DENIED: role '${actorRow.role_code}' cannot preview ${input.target_action}`,
        );
      }
      if (actorRow.role_code !== 'owner' && actorRow.role_code !== 'accountant') {
        if (!actorRow.branch_id) {
          throw new Error(
            `RBAC_DENIED: role '${actorRow.role_code}' requires branch scope for accounting.ledgerPreview`,
          );
        }
        const referencedBranches = collectReferencedBranches(ctx, input);
        const isTransferPreview =
          input.target_action === 'inventory.transfer.dispatch' ||
          input.target_action === 'inventory.transfer.confirmReceive';
        if (isTransferPreview) {
          if (referencedBranches.length > 0 && !referencedBranches.includes(actorRow.branch_id)) {
            throw new Error(
              `CROSS_BRANCH_DENIED: transfer preview is outside branch '${actorRow.branch_id}'`,
            );
          }
        } else {
          for (const targetBranch of referencedBranches) {
            if (targetBranch !== actorRow.branch_id) {
              throw new Error(
                `CROSS_BRANCH_DENIED: role '${actorRow.role_code}' cannot preview branch '${targetBranch}'`,
              );
            }
          }
        }
      }
    }

    const jlMaxRow = ctx.db
      .prepare('SELECT COALESCE(MAX(rowid), 0) AS max_id FROM journal_lines')
      .get() as { max_id: number } | undefined;
    const smMaxRow = ctx.db
      .prepare('SELECT COALESCE(MAX(rowid), 0) AS max_id FROM stock_movements')
      .get() as { max_id: number } | undefined;

    const jlBaseline = Number(jlMaxRow?.max_id ?? 0);
    const smBaseline = Number(smMaxRow?.max_id ?? 0);

    let journalLines: LedgerPreviewJournalLine[] = [];
    let stockImpacts: LedgerPreviewStockImpact[] = [];
    const warnings: string[] = [];

    const previewExec = executeRegisteredAction(input.target_action, input.payload, {
      db: ctx.db,
      actorType: ctx.actorType,
      actorId: ctx.actorId,
      deviceId: ctx.deviceId,
      dryRun: true,
      overrideByUserId: ctx.overrideByUserId,
      enforcePluginEntitlements: true,
      branchId: input.branch_id ?? null,
      onBeforeDryRunRollback(dryCtx) {
        journalLines = dryCtx.db
          .prepare(
            `SELECT jl.account_id,
                    a.code AS account_code,
                    a.name AS account_name,
                    jl.debit_piasters,
                    jl.credit_piasters,
                    jl.memo,
                    je.entry_date,
                    je.description,
                    je.reference_type
             FROM journal_lines jl
             JOIN accounts a ON a.id = jl.account_id
             JOIN journal_entries je ON je.id = jl.journal_entry_id
             WHERE jl.rowid > ?
             ORDER BY jl.rowid ASC`,
          )
          .all(jlBaseline) as unknown as LedgerPreviewJournalLine[];

        stockImpacts = dryCtx.db
          .prepare(
            `SELECT sm.warehouse_id,
                    w.name AS warehouse_name,
                    sm.item_id,
                    i.sku AS item_sku,
                    i.name AS item_name,
                    sm.movement_type,
                    sm.quantity_delta_base_units,
                    sm.cost_piasters_total
             FROM stock_movements sm
             JOIN warehouses w ON w.id = sm.warehouse_id
             JOIN items i ON i.id = sm.item_id
             WHERE sm.rowid > ?
             ORDER BY sm.rowid ASC`,
          )
          .all(smBaseline) as unknown as LedgerPreviewStockImpact[];
      },
    });

    const totalDebit = journalLines.reduce((sum, l) => sum + Number(l.debit_piasters), 0);
    const totalCredit = journalLines.reduce((sum, l) => sum + Number(l.credit_piasters), 0);

    if (journalLines.length === 0 && stockImpacts.length === 0) {
      warnings.push('NO_LEDGER_OR_STOCK_IMPACT');
    }

    return {
      target_action: input.target_action,
      dry_run: true,
      journal_lines: journalLines,
      total_debit_piasters: totalDebit,
      total_credit_piasters: totalCredit,
      balanced: totalDebit === totalCredit,
      stock_impacts: stockImpacts,
      warnings,
      action_output: previewExec.data,
    };
  },
});
