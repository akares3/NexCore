import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { assertOwnerOrDelegatedCapability, defineAction } from '@nexcore/core';
import { ensureV26Schema, isV26SchemaApplied } from '@nexcore/database';
import { getWarehouseItemCost, rebuildItemCostProjection } from '../costing-engine.js';
import { assertWarehouseBelongsToBranch, canActorViewItemCost } from '../stock-parity.js';
import {
  assertInventoryPeriodOpen,
  postBalancedInventoryJournalEntry,
  postInventoryJournalReversal,
  resolveDefaultInventoryCostCenterId,
  validateInventoryCostCenterId,
  type InventoryJournalLineInput,
} from './gl-helper.js';
import type { CountedLineInput, ReconciledItemSummary } from './inventory-actions.js';
import type { PurchaseWithGlLineInput } from './phase7-catalog-purchase-actions.js';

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
  return trimmed.length > 0 ? trimmed : undefined;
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
  if (raw === undefined || raw === null) {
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

function generateAmendedPurchaseInvoiceNumber(
  db: DatabaseSync,
  supplierId: string,
  originalNumber: string,
  isAlreadyAmended: boolean,
): string {
  const baseMatch = isAlreadyAmended ? /^(.*?)-(\d+)$/.exec(originalNumber) : null;
  const base = baseMatch?.[1] ?? originalNumber;
  let rev = baseMatch?.[2] ? Number.parseInt(baseMatch[2], 10) + 1 : 1;
  let candidate = `${base}-${String(rev)}`;
  while (
    db
      .prepare('SELECT 1 FROM purchase_invoices WHERE supplier_id = ? AND invoice_number = ?')
      .get(supplierId, candidate) !== undefined
  ) {
    rev += 1;
    candidate = `${base}-${String(rev)}`;
  }
  return candidate;
}

// ============================================================
// 1. inventory.purchase.submit
// ============================================================
export interface PurchaseSubmitInput {
  purchase_invoice_id: string;
  invoice_date?: string;
  cost_center_id?: string;
}

export interface PurchaseSubmitOutput {
  purchase_invoice_id: string;
  supplier_id: string;
  invoice_number: string;
  invoice_date: string;
  subtotal_piasters: number;
  vat_input_receivable_piasters: number;
  total_piasters: number;
  status: 'posted';
  docstatus: 1;
  cost_center_id: string | null;
  journal_entry_id: string | null;
  movement_ids: string[];
}

export const inventoryPurchaseSubmitAction = defineAction<
  PurchaseSubmitInput,
  PurchaseSubmitOutput
>({
  name: 'inventory.purchase.submit',
  module: 'inventory',
  permissionCode: 'inventory.purchase.record',
  description:
    'Submits a draft purchase invoice (docstatus 0 -> 1): inserts purchase stock movements, rebuilds per-warehouse moving average cost, and posts balanced GL (1210/1310 vs 2010).',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'purchase_invoices',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.purchase.submit');
    return {
      purchase_invoice_id: requireString(obj, 'purchase_invoice_id', 'inventory.purchase.submit'),
      invoice_date: optionalString(obj, 'invoice_date'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(input) {
    return input.purchase_invoice_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'inventory.purchase_recorded',
      aggregateType: 'purchase_invoices',
      aggregateId: output.purchase_invoice_id,
      payload: {
        purchase_invoice_id: output.purchase_invoice_id,
        supplier_id: output.supplier_id,
        subtotal_piasters: output.subtotal_piasters,
        vat_input_receivable_piasters: output.vat_input_receivable_piasters,
        total_piasters: output.total_piasters,
        journal_entry_id: output.journal_entry_id,
        schema_version: 1,
      },
    };
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);

    const inv = ctx.db
      .prepare(
        `SELECT id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
                subtotal_piasters, vat_piasters, total_piasters, status, docstatus, cost_center_id
         FROM purchase_invoices
         WHERE id = ?`,
      )
      .get(input.purchase_invoice_id) as unknown as
      | {
          id: string;
          branch_id: string;
          warehouse_id: string;
          supplier_id: string;
          invoice_number: string;
          invoice_date: string;
          subtotal_piasters: number;
          vat_piasters: number;
          total_piasters: number;
          status: string;
          docstatus: number;
          cost_center_id: string | null;
        }
      | undefined;

    if (!inv) {
      throw new Error(`PURCHASE_INVOICE_NOT_FOUND: '${input.purchase_invoice_id}'`);
    }
    if (inv.docstatus !== 0) {
      throw new Error(
        `PURCHASE_INVOICE_NOT_DRAFT: invoice '${inv.id}' has docstatus=${String(inv.docstatus)}`,
      );
    }

    const lines = ctx.db
      .prepare(
        `SELECT id, item_id, purchase_qty, quantity_base_units,
                unit_cost_milli_piasters, line_net_piasters, line_vat_piasters, line_total_piasters
         FROM purchase_invoice_lines
         WHERE purchase_invoice_id = ?
         ORDER BY rowid ASC`,
      )
      .all(inv.id) as unknown as Array<{
      id: string;
      item_id: string;
      purchase_qty: number;
      quantity_base_units: number;
      unit_cost_milli_piasters: number;
      line_net_piasters: number;
      line_vat_piasters: number;
      line_total_piasters: number;
    }>;

    if (lines.length === 0) {
      throw new Error(`PURCHASE_INVOICE_HAS_NO_LINES: '${inv.id}'`);
    }

    const effectiveDate = input.invoice_date ?? inv.invoice_date;
    assertInventoryPeriodOpen(ctx.db, inv.branch_id, effectiveDate);

    const costCenterId = input.cost_center_id
      ? validateInventoryCostCenterId(ctx.db, input.cost_center_id)
      : inv.cost_center_id
        ? validateInventoryCostCenterId(ctx.db, inv.cost_center_id)
        : resolveDefaultInventoryCostCenterId(ctx.db, inv.branch_id);

    const nowIso = new Date().toISOString();
    const createdBy = ctx.actorId ?? 'user_owner_default';
    const movementActorBy = ctx.actorType === 'user' ? createdBy : ctx.actorId;
    const movementIds: string[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;

      const movId = `mov_${crypto.randomUUID()}`;
      const movIdemKey = ctx.dryRun
        ? `dry_purch_sub_mov_${ctx.idempotencyKey}_${i}`
        : `purch_sub_mov:${inv.id}:${i}`;

      ctx.db
        .prepare(
          `INSERT INTO stock_movements (
            id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
            unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
            cost_basis, reference_type, reference_id, void_of_movement_id,
            idempotency_key, actor_type, created_by, created_at
          ) VALUES (?, ?, ?, 'purchase', ?, ?, ?, 0, 'manual', 'purchase_invoice', ?, NULL, ?, ?, ?, ?)`,
        )
        .run(
          movId,
          inv.warehouse_id,
          line.item_id,
          Number(line.quantity_base_units),
          Number(line.unit_cost_milli_piasters),
          Number(line.line_net_piasters),
          inv.id,
          movIdemKey,
          ctx.actorType,
          movementActorBy,
          nowIso,
        );

      movementIds.push(movId);
      rebuildItemCostProjection(ctx.db, line.item_id, inv.warehouse_id);
    }

    let journalEntryId: string | null = null;
    if (inv.total_piasters > 0) {
      const glLines: InventoryJournalLineInput[] = [];
      if (inv.subtotal_piasters > 0) {
        glLines.push({
          system_role: 'inventory_asset',
          cost_center_id: costCenterId,
          debit_piasters: inv.subtotal_piasters,
          credit_piasters: 0,
          memo: `مشتريات مخزنية فاتورة ${inv.invoice_number}`,
        });
      }
      if (inv.vat_piasters > 0) {
        glLines.push({
          system_role: 'vat_input_receivable',
          cost_center_id: costCenterId,
          debit_piasters: inv.vat_piasters,
          credit_piasters: 0,
          memo: `ضريبة مدخلات فاتورة ${inv.invoice_number}`,
        });
      }
      glLines.push({
        system_role: 'supplier_payable',
        subledger_entity_type: 'supplier',
        subledger_entity_id: inv.supplier_id,
        cost_center_id: costCenterId,
        debit_piasters: 0,
        credit_piasters: inv.total_piasters,
        memo: `استحقاق مورد فاتورة ${inv.invoice_number}`,
      });

      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId: inv.branch_id,
        entryDate: effectiveDate,
        description: `فاتورة شراء ${inv.invoice_number}`,
        referenceType: 'purchase_invoice',
        referenceId: inv.id,
        idempotencyKey: ctx.dryRun
          ? `dry_purch_sub_gl_${ctx.idempotencyKey}`
          : `purch_sub_gl:${inv.id}`,
        createdBy,
        lines: glLines,
      });
      journalEntryId = je.journal_entry_id;
    }

    ctx.db
      .prepare(
        `UPDATE purchase_invoices
         SET docstatus = 1,
             status = 'posted',
             invoice_date = ?,
             cost_center_id = ?,
             journal_entry_id = ?
         WHERE id = ?`,
      )
      .run(effectiveDate, costCenterId, journalEntryId, inv.id);

    return {
      purchase_invoice_id: inv.id,
      supplier_id: inv.supplier_id,
      invoice_number: inv.invoice_number,
      invoice_date: effectiveDate,
      subtotal_piasters: inv.subtotal_piasters,
      vat_input_receivable_piasters: inv.vat_piasters,
      total_piasters: inv.total_piasters,
      status: 'posted',
      docstatus: 1,
      cost_center_id: costCenterId,
      journal_entry_id: journalEntryId,
      movement_ids: movementIds,
    };
  },
});

// ============================================================
// 2. inventory.purchase.cancel
// ============================================================
export interface PurchaseCancelInput {
  purchase_invoice_id: string;
  cancel_reason: string;
  cancel_date?: string;
}

export interface PurchaseCancelOutput {
  purchase_invoice_id: string;
  status: 'reversed';
  docstatus: 2;
  reversed_movement_ids: string[];
  reversal_journal_entry_id: string | null;
  cancel_reason: string;
}

export const inventoryPurchaseCancelAction = defineAction<
  PurchaseCancelInput,
  PurchaseCancelOutput
>({
  name: 'inventory.purchase.cancel',
  module: 'inventory',
  permissionCode: 'inventory.purchase.reverse',
  additionalPermissionCodes: ['inventory.purchase.record'],
  description:
    'Cancels a submitted unpaid purchase invoice (docstatus 1 -> 2) with immutable stock & GL reversals linked via void_of_movement_id and reversal_of_entry_id.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'purchase_invoices',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.purchase.cancel');
    return {
      purchase_invoice_id: requireString(obj, 'purchase_invoice_id', 'inventory.purchase.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'inventory.purchase.cancel'),
      cancel_date: optionalString(obj, 'cancel_date'),
    };
  },
  getEntityId(input) {
    return input.purchase_invoice_id;
  },
  buildOutboxEvent(input, output) {
    return {
      eventType: 'inventory.purchase_reversed',
      aggregateType: 'purchase_invoices',
      aggregateId: input.purchase_invoice_id,
      payload: {
        purchase_invoice_id: input.purchase_invoice_id,
        reason: input.cancel_reason,
        reversed_movement_ids: output.reversed_movement_ids,
        reversal_journal_entry_id: output.reversal_journal_entry_id,
      },
    };
  },
  handler(ctx, input) {
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'inventory.purchase.cancel');
    ensureV26Schema(ctx.db);

    const inv = ctx.db
      .prepare(
        `SELECT id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
                subtotal_piasters, vat_piasters, total_piasters, paid_amount_piasters,
                status, docstatus, journal_entry_id, cost_center_id
         FROM purchase_invoices
         WHERE id = ?`,
      )
      .get(input.purchase_invoice_id) as unknown as
      | {
          id: string;
          branch_id: string;
          warehouse_id: string;
          supplier_id: string;
          invoice_number: string;
          invoice_date: string;
          subtotal_piasters: number;
          vat_piasters: number;
          total_piasters: number;
          paid_amount_piasters: number;
          status: string;
          docstatus: number;
          journal_entry_id: string | null;
          cost_center_id: string | null;
        }
      | undefined;

    if (!inv) {
      throw new Error(`PURCHASE_INVOICE_NOT_FOUND: '${input.purchase_invoice_id}'`);
    }
    if (inv.docstatus === 0) {
      throw new Error(`PURCHASE_INVOICE_NOT_SUBMITTED: cannot cancel draft invoice '${inv.id}'`);
    }
    if (inv.docstatus === 2 || inv.status === 'reversed') {
      throw new Error(`PURCHASE_INVOICE_ALREADY_CANCELLED: '${inv.id}'`);
    }

    const activePaymentRef = ctx.db
      .prepare(
        `SELECT per.payment_entry_id
         FROM payment_entry_references per
         JOIN payment_entries pe ON pe.id = per.payment_entry_id
         WHERE per.reference_type = 'purchase_invoice'
           AND per.reference_id = ?
           AND pe.docstatus = 1
         LIMIT 1`,
      )
      .get(inv.id) as unknown as { payment_entry_id: string } | undefined;

    if (inv.paid_amount_piasters > 0 || activePaymentRef) {
      throw new Error(
        `PURCHASE_HAS_ACTIVE_PAYMENTS: cancel linked supplier payments before cancelling purchase invoice '${inv.id}'`,
      );
    }

    const nowIso = new Date().toISOString();
    const cancelDate = input.cancel_date ?? nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, inv.branch_id, inv.invoice_date);
    assertInventoryPeriodOpen(ctx.db, inv.branch_id, cancelDate);

    const origMovements = ctx.db
      .prepare(
        `SELECT id, item_id, quantity_delta_base_units, unit_cost_milli_piasters, cost_piasters_total
         FROM stock_movements
         WHERE reference_type = 'purchase_invoice'
           AND reference_id = ?
           AND void_of_movement_id IS NULL
         ORDER BY rowid ASC`,
      )
      .all(inv.id) as unknown as Array<{
      id: string;
      item_id: string;
      quantity_delta_base_units: number;
      unit_cost_milli_piasters: number;
      cost_piasters_total: number;
    }>;

    const movementActorBy =
      ctx.actorType === 'user' ? (ctx.actorId ?? 'user_owner_default') : ctx.actorId;
    const reversedMovementIds: string[] = [];

    for (let i = 0; i < origMovements.length; i += 1) {
      const mv = origMovements[i];
      if (!mv) continue;

      const revId = `mov_${crypto.randomUUID()}`;
      const revIdemKey = ctx.dryRun
        ? `dry_purch_cancel_mov_${ctx.idempotencyKey}_${i}`
        : `purch_cancel_mov:${inv.id}:${mv.id}:${i}`;

      ctx.db
        .prepare(
          `INSERT INTO stock_movements (
            id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
            unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
            cost_basis, reference_type, reference_id, void_of_movement_id,
            idempotency_key, actor_type, created_by, created_at
          ) VALUES (?, ?, ?, 'purchase', ?, ?, ?, 0, 'manual', 'purchase_cancel', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          revId,
          inv.warehouse_id,
          mv.item_id,
          -Number(mv.quantity_delta_base_units),
          Number(mv.unit_cost_milli_piasters),
          Number(mv.cost_piasters_total),
          inv.id,
          mv.id,
          revIdemKey,
          ctx.actorType,
          movementActorBy,
          nowIso,
        );

      reversedMovementIds.push(revId);
      rebuildItemCostProjection(ctx.db, mv.item_id, inv.warehouse_id);
    }

    let reversalJournalEntryId: string | null = null;
    if (inv.journal_entry_id) {
      const revJe = postInventoryJournalReversal(ctx.db, {
        originalJournalEntryId: inv.journal_entry_id,
        branchId: inv.branch_id,
        entryDate: cancelDate,
        description: `إلغاء فاتورة شراء ${inv.invoice_number} (${input.cancel_reason})`,
        referenceType: 'purchase_cancel',
        referenceId: inv.id,
        idempotencyKey: ctx.dryRun
          ? `dry_purch_cancel_gl_${ctx.idempotencyKey}`
          : `purch_cancel_gl:${inv.id}`,
        createdBy: ctx.actorId,
      });
      reversalJournalEntryId = revJe.journal_entry_id;
    } else if (inv.total_piasters > 0) {
      const revLines: InventoryJournalLineInput[] = [
        {
          system_role: 'supplier_payable',
          subledger_entity_type: 'supplier',
          subledger_entity_id: inv.supplier_id,
          cost_center_id: inv.cost_center_id,
          debit_piasters: inv.total_piasters,
          credit_piasters: 0,
          memo: `عكس ذمة مورد فاتورة ${inv.invoice_number}`,
        },
      ];
      if (inv.subtotal_piasters > 0) {
        revLines.push({
          system_role: 'inventory_asset',
          cost_center_id: inv.cost_center_id,
          debit_piasters: 0,
          credit_piasters: inv.subtotal_piasters,
          memo: `عكس مخزون فاتورة ${inv.invoice_number}`,
        });
      }
      if (inv.vat_piasters > 0) {
        revLines.push({
          system_role: 'vat_input_receivable',
          cost_center_id: inv.cost_center_id,
          debit_piasters: 0,
          credit_piasters: inv.vat_piasters,
          memo: `عكس ضريبة مدخلات فاتورة ${inv.invoice_number}`,
        });
      }
      const revJe = postBalancedInventoryJournalEntry(ctx.db, {
        branchId: inv.branch_id,
        entryDate: cancelDate,
        description: `إلغاء فاتورة شراء ${inv.invoice_number} (${input.cancel_reason})`,
        referenceType: 'purchase_cancel',
        referenceId: inv.id,
        idempotencyKey: ctx.dryRun
          ? `dry_purch_cancel_gl_${ctx.idempotencyKey}`
          : `purch_cancel_gl:${inv.id}`,
        createdBy: ctx.actorId,
        lines: revLines,
      });
      reversalJournalEntryId = revJe.journal_entry_id;
    }

    ctx.db
      .prepare(
        `UPDATE purchase_invoices
         SET docstatus = 2,
             status = 'reversed',
             reversal_journal_entry_id = ?,
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversalJournalEntryId, input.cancel_reason, ctx.actorId, nowIso, inv.id);

    return {
      purchase_invoice_id: inv.id,
      status: 'reversed',
      docstatus: 2,
      reversed_movement_ids: reversedMovementIds,
      reversal_journal_entry_id: reversalJournalEntryId,
      cancel_reason: input.cancel_reason,
    };
  },
});

// ============================================================
// 3. inventory.purchase.amend
// ============================================================
export interface PurchaseAmendInput {
  purchase_invoice_id: string;
  invoice_number?: string;
  invoice_date?: string;
  cost_center_id?: string;
  lines?: PurchaseWithGlLineInput[];
}

export interface PurchaseAmendOutput {
  purchase_invoice_id: string;
  amended_from: string;
  supplier_id: string;
  invoice_number: string;
  invoice_date: string;
  subtotal_piasters: number;
  vat_input_receivable_piasters: number;
  total_piasters: number;
  status: 'draft';
  docstatus: 0;
  cost_center_id: string | null;
}

export const inventoryPurchaseAmendAction = defineAction<
  PurchaseAmendInput,
  PurchaseAmendOutput
>({
  name: 'inventory.purchase.amend',
  module: 'inventory',
  permissionCode: 'inventory.purchase.record',
  description:
    'Creates a new draft purchase invoice (docstatus=0) referencing a cancelled purchase invoice (docstatus=2) via amended_from.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'purchase_invoices',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.purchase.amend');
    let lines: PurchaseWithGlLineInput[] | undefined;
    if (obj['lines'] !== undefined && obj['lines'] !== null) {
      const rawLines = parseArrayInput(obj['lines'], 'lines', 'inventory.purchase.amend');
      if (rawLines.length === 0) {
        throw new Error('inventory.purchase.amend.lines must not be empty when provided');
      }
      lines = rawLines.map((entry, idx) => {
        const l = asRecord(entry, `purchase_line[${idx}]`);
        const purchaseQty = requireInt(l, 'purchase_qty', 'purchase_line');
        if (purchaseQty <= 0) {
          throw new Error(`purchase_line[${idx}].purchase_qty must be > 0`);
        }
        const lineNet = requireInt(l, 'line_net_piasters', 'purchase_line');
        const lineVat = optionalInt(l, 'line_vat_piasters') ?? 0;
        if (lineNet < 0 || lineVat < 0) {
          throw new Error(`purchase_line[${idx}] amounts must be >= 0`);
        }
        return {
          item_id: requireString(l, 'item_id', 'purchase_line'),
          purchase_qty: purchaseQty,
          quantity_base_units: optionalInt(l, 'quantity_base_units'),
          unit_cost_milli_piasters: optionalInt(l, 'unit_cost_milli_piasters'),
          line_net_piasters: lineNet,
          line_vat_piasters: lineVat,
        };
      });
    }

    return {
      purchase_invoice_id: requireString(obj, 'purchase_invoice_id', 'inventory.purchase.amend'),
      invoice_number: optionalString(obj, 'invoice_number'),
      invoice_date: optionalString(obj, 'invoice_date'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
      lines,
    };
  },
  getEntityId(_input, output) {
    return output.purchase_invoice_id;
  },
  handler(ctx, input) {
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'inventory.purchase.amend');
    ensureV26Schema(ctx.db);

    const orig = ctx.db
      .prepare(
        `SELECT id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
                docstatus, amended_from, cost_center_id
         FROM purchase_invoices
         WHERE id = ?`,
      )
      .get(input.purchase_invoice_id) as unknown as
      | {
          id: string;
          branch_id: string;
          warehouse_id: string;
          supplier_id: string;
          invoice_number: string;
          invoice_date: string;
          docstatus: number;
          amended_from: string | null;
          cost_center_id: string | null;
        }
      | undefined;

    if (!orig) {
      throw new Error(`PURCHASE_INVOICE_NOT_FOUND: '${input.purchase_invoice_id}'`);
    }
    if (orig.docstatus !== 2) {
      throw new Error(
        `AMEND_REQUIRES_CANCELLED_DOCUMENT: purchase invoice '${orig.id}' must be cancelled (docstatus=2) before amending`,
      );
    }

    const nextInvoiceNumber =
      input.invoice_number ??
      generateAmendedPurchaseInvoiceNumber(
        ctx.db,
        orig.supplier_id,
        orig.invoice_number,
        orig.amended_from !== null,
      );

    const dup = ctx.db
      .prepare('SELECT id FROM purchase_invoices WHERE supplier_id = ? AND invoice_number = ?')
      .get(orig.supplier_id, nextInvoiceNumber) as unknown as { id: string } | undefined;
    if (dup) {
      throw new Error(
        `duplicate_invoice: invoice ${nextInvoiceNumber} already exists (id=${dup.id})`,
      );
    }

    const nextInvoiceDate = input.invoice_date ?? orig.invoice_date;
    const costCenterId = input.cost_center_id
      ? validateInventoryCostCenterId(ctx.db, input.cost_center_id)
      : (orig.cost_center_id ?? resolveDefaultInventoryCostCenterId(ctx.db, orig.branch_id));

    interface ResolvedLine {
      itemId: string;
      purchaseQty: number;
      qtyBaseUnits: number;
      unitCostMilli: number;
      lineNet: number;
      lineVat: number;
      lineTotal: number;
    }

    const resolvedLines: ResolvedLine[] = [];
    let subtotalPiasters = 0;
    let vatPiasters = 0;

    if (input.lines) {
      for (const line of input.lines) {
        const itemRow = ctx.db
          .prepare('SELECT id, conversion_to_base FROM items WHERE id = ?')
          .get(line.item_id) as unknown as { id: string; conversion_to_base: number } | undefined;
        if (!itemRow) {
          throw new Error(`ITEM_NOT_FOUND: '${line.item_id}'`);
        }
        const qtyBase = line.quantity_base_units ?? line.purchase_qty * itemRow.conversion_to_base;
        if (qtyBase <= 0) {
          throw new Error(
            `INVALID_PURCHASE_QUANTITY: item '${line.item_id}' quantity_base_units <= 0`,
          );
        }
        const unitCostMilli =
          line.unit_cost_milli_piasters ?? Math.round((line.line_net_piasters * 1000) / qtyBase);
        const lineTotal = line.line_net_piasters + line.line_vat_piasters;
        subtotalPiasters += line.line_net_piasters;
        vatPiasters += line.line_vat_piasters;
        resolvedLines.push({
          itemId: line.item_id,
          purchaseQty: line.purchase_qty,
          qtyBaseUnits: qtyBase,
          unitCostMilli,
          lineNet: line.line_net_piasters,
          lineVat: line.line_vat_piasters,
          lineTotal,
        });
      }
    } else {
      const origLines = ctx.db
        .prepare(
          `SELECT item_id, purchase_qty, quantity_base_units, unit_cost_milli_piasters,
                  line_net_piasters, line_vat_piasters, line_total_piasters
           FROM purchase_invoice_lines
           WHERE purchase_invoice_id = ?
           ORDER BY rowid ASC`,
        )
        .all(orig.id) as unknown as Array<{
        item_id: string;
        purchase_qty: number;
        quantity_base_units: number;
        unit_cost_milli_piasters: number;
        line_net_piasters: number;
        line_vat_piasters: number;
        line_total_piasters: number;
      }>;

      for (const ol of origLines) {
        subtotalPiasters += Number(ol.line_net_piasters);
        vatPiasters += Number(ol.line_vat_piasters);
        resolvedLines.push({
          itemId: ol.item_id,
          purchaseQty: Number(ol.purchase_qty),
          qtyBaseUnits: Number(ol.quantity_base_units),
          unitCostMilli: Number(ol.unit_cost_milli_piasters),
          lineNet: Number(ol.line_net_piasters),
          lineVat: Number(ol.line_vat_piasters),
          lineTotal: Number(ol.line_total_piasters),
        });
      }
    }

    const totalPiasters = subtotalPiasters + vatPiasters;
    const newInvoiceId = `pinv_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const createdBy = ctx.actorId ?? 'user_owner_default';

    ctx.db
      .prepare(
        `INSERT INTO purchase_invoices (
          id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
          subtotal_piasters, vat_piasters, total_piasters, paid_amount_piasters,
          status, journal_entry_id, idempotency_key, created_by, created_at,
          docstatus, amended_from, cost_center_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'posted', NULL, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        newInvoiceId,
        orig.branch_id,
        orig.warehouse_id,
        orig.supplier_id,
        nextInvoiceNumber,
        nextInvoiceDate,
        subtotalPiasters,
        vatPiasters,
        totalPiasters,
        `pinv_amend_${ctx.idempotencyKey}`,
        createdBy,
        nowIso,
        orig.id,
        costCenterId,
      );

    for (const rl of resolvedLines) {
      ctx.db
        .prepare(
          `INSERT INTO purchase_invoice_lines (
            id, purchase_invoice_id, item_id, purchase_qty, quantity_base_units,
            unit_cost_milli_piasters, line_net_piasters, line_vat_piasters, line_total_piasters
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `pil_${crypto.randomUUID()}`,
          newInvoiceId,
          rl.itemId,
          rl.purchaseQty,
          rl.qtyBaseUnits,
          rl.unitCostMilli,
          rl.lineNet,
          rl.lineVat,
          rl.lineTotal,
        );
    }

    return {
      purchase_invoice_id: newInvoiceId,
      amended_from: orig.id,
      supplier_id: orig.supplier_id,
      invoice_number: nextInvoiceNumber,
      invoice_date: nextInvoiceDate,
      subtotal_piasters: subtotalPiasters,
      vat_input_receivable_piasters: vatPiasters,
      total_piasters: totalPiasters,
      status: 'draft',
      docstatus: 0,
      cost_center_id: costCenterId,
    };
  },
});

// ============================================================
// 4. inventory.stockCount.submit
// ============================================================
export interface StockCountSubmitInput {
  stock_count_id: string;
  approved_by_user_id?: string;
  as_of_date?: string;
  cost_center_id?: string;
}

export interface StockCountSubmitOutput {
  stock_count_id: string;
  warehouse_id: string;
  status: 'reconciled';
  docstatus: 1;
  reconciled_at: string;
  cost_center_id: string | null;
  journal_entry_id: string | null;
  movement_ids: string[];
  items: ReconciledItemSummary[];
}

export const inventoryStockCountSubmitAction = defineAction<
  StockCountSubmitInput,
  StockCountSubmitOutput
>({
  name: 'inventory.stockCount.submit',
  module: 'inventory',
  permissionCode: 'inventory.stock.reconcile',
  description:
    'Submits a draft stock count (docstatus 0 -> 1): posts reconciliation stock movements, rebuilds per-warehouse costs, posts balanced GL (5030/1210), and writes stock_valuations.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_counts',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.stockCount.submit');
    return {
      stock_count_id: requireString(obj, 'stock_count_id', 'inventory.stockCount.submit'),
      approved_by_user_id: optionalString(obj, 'approved_by_user_id'),
      as_of_date: optionalString(obj, 'as_of_date'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(input) {
    return input.stock_count_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'inventory.stock_reconciled',
      aggregateType: 'stock_counts',
      aggregateId: output.stock_count_id,
      payload: {
        stock_count_id: output.stock_count_id,
        warehouse_id: output.warehouse_id,
        journal_entry_id: output.journal_entry_id,
        items: output.items,
      },
    };
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);

    const sc = ctx.db
      .prepare(
        `SELECT id, warehouse_id, status, counted_by, approved_by, docstatus, cost_center_id
         FROM stock_counts
         WHERE id = ?`,
      )
      .get(input.stock_count_id) as unknown as
      | {
          id: string;
          warehouse_id: string;
          status: string;
          counted_by: string;
          approved_by: string | null;
          docstatus: number;
          cost_center_id: string | null;
        }
      | undefined;

    if (!sc) {
      throw new Error(`STOCK_COUNT_NOT_FOUND: '${input.stock_count_id}'`);
    }
    if (sc.docstatus !== 0 || sc.status !== 'draft') {
      throw new Error(
        `STOCK_COUNT_NOT_DRAFT: stock count '${sc.id}' has docstatus=${String(sc.docstatus)}, status='${sc.status}'`,
      );
    }

    const approverId = input.approved_by_user_id ?? sc.approved_by ?? ctx.actorId ?? 'user_owner_default';
    const approver = ctx.db
      .prepare(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1 AND r.code IN ('owner', 'manager', 'accountant')`,
      )
      .get(approverId) as unknown as { id: string } | undefined;
    if (!approver) {
      throw new Error(
        'RBAC_DENIED: stock count submission requires active manager, owner, or accountant approval',
      );
    }

    const lines = ctx.db
      .prepare(
        `SELECT id, item_id, counted_qty_base_units
         FROM stock_count_lines
         WHERE stock_count_id = ?
         ORDER BY rowid ASC`,
      )
      .all(sc.id) as unknown as Array<{
      id: string;
      item_id: string;
      counted_qty_base_units: number;
    }>;

    if (lines.length === 0) {
      throw new Error(`STOCK_COUNT_HAS_NO_LINES: '${sc.id}'`);
    }

    const branchId = assertWarehouseBelongsToBranch(ctx.db, sc.warehouse_id);
    const nowIso = new Date().toISOString();
    const asOfDate = input.as_of_date ?? nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, branchId, asOfDate);

    const costCenterId = input.cost_center_id
      ? validateInventoryCostCenterId(ctx.db, input.cost_center_id)
      : sc.cost_center_id
        ? validateInventoryCostCenterId(ctx.db, sc.cost_center_id)
        : resolveDefaultInventoryCostCenterId(ctx.db, branchId);

    interface PreparedLine {
      index: number;
      lineId: string;
      itemId: string;
      systemQty: number;
      countedQty: number;
      varianceQty: number;
      avgCostMilli: number;
      varianceCostPiasters: number;
    }

    const prepared: PreparedLine[] = [];
    let totalShortagePiasters = 0;
    let totalOveragePiasters = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;

      const projectionBefore = rebuildItemCostProjection(ctx.db, line.item_id, sc.warehouse_id);
      const systemQty = projectionBefore.qtyBaseUnits;
      const countedQty = Number(line.counted_qty_base_units);
      const varianceQty = countedQty - systemQty;
      const avgCostMilli = projectionBefore.avgCostMilliPiasters;
      const varianceCostPiasters = Math.round((varianceQty * avgCostMilli) / 1000);

      if (varianceCostPiasters < 0) {
        totalShortagePiasters += Math.abs(varianceCostPiasters);
      } else if (varianceCostPiasters > 0) {
        totalOveragePiasters += varianceCostPiasters;
      }

      prepared.push({
        index: i,
        lineId: line.id,
        itemId: line.item_id,
        systemQty,
        countedQty,
        varianceQty,
        avgCostMilli,
        varianceCostPiasters,
      });
    }

    let journalEntryId: string | null = null;
    const glLines: InventoryJournalLineInput[] = [];
    if (totalShortagePiasters > 0) {
      glLines.push(
        {
          system_role: 'inventory_waste_adjustment',
          cost_center_id: costCenterId,
          debit_piasters: totalShortagePiasters,
          credit_piasters: 0,
          memo: `Stock count shortage adjustment (${sc.id})`,
        },
        {
          system_role: 'inventory_asset',
          cost_center_id: costCenterId,
          debit_piasters: 0,
          credit_piasters: totalShortagePiasters,
          memo: `Inventory reduction for count shortage (${sc.id})`,
        },
      );
    }
    if (totalOveragePiasters > 0) {
      glLines.push(
        {
          system_role: 'inventory_asset',
          cost_center_id: costCenterId,
          debit_piasters: totalOveragePiasters,
          credit_piasters: 0,
          memo: `Inventory increase for count overage (${sc.id})`,
        },
        {
          system_role: 'inventory_waste_adjustment',
          cost_center_id: costCenterId,
          debit_piasters: 0,
          credit_piasters: totalOveragePiasters,
          memo: `Stock count overage gain (${sc.id})`,
        },
      );
    }

    if (glLines.length > 0) {
      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId,
        entryDate: asOfDate,
        description: `Stock reconciliation variance (${sc.warehouse_id} / ${sc.id})`,
        referenceType: 'stock_reconciliation',
        referenceId: sc.id,
        idempotencyKey: ctx.dryRun
          ? `dry_sc_sub_gl_${ctx.idempotencyKey}`
          : `sc_sub_gl:${sc.id}`,
        createdBy: ctx.actorId ?? approverId,
        lines: glLines,
      });
      journalEntryId = je.journal_entry_id;
    }

    const movementIds: string[] = [];
    const summaries: ReconciledItemSummary[] = [];
    const movementActorBy =
      ctx.actorType === 'user' ? (ctx.actorId ?? approverId) : ctx.actorId;

    for (const prep of prepared) {
      ctx.db
        .prepare(
          `UPDATE stock_count_lines
           SET system_qty_base_units = ?,
               variance_qty_base_units = ?,
               variance_cost_piasters = ?
           WHERE id = ?`,
        )
        .run(prep.systemQty, prep.varianceQty, prep.varianceCostPiasters, prep.lineId);

      if (prep.varianceQty !== 0) {
        const movId = `mov_${crypto.randomUUID()}`;
        const movIdemKey = ctx.dryRun
          ? `dry_sc_sub_mov_${ctx.idempotencyKey}_${prep.index}`
          : `sc_sub_mov:${sc.id}:${prep.index}`;

        ctx.db
          .prepare(
            `INSERT INTO stock_movements (
              id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
              unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
              cost_basis, reference_type, reference_id, void_of_movement_id,
              idempotency_key, actor_type, created_by, created_at
            ) VALUES (?, ?, ?, 'reconciliation_adjustment', ?, ?, ?, 0, 'avg_cost', 'stock_count', ?, NULL, ?, ?, ?, ?)`,
          )
          .run(
            movId,
            sc.warehouse_id,
            prep.itemId,
            prep.varianceQty,
            prep.avgCostMilli,
            Math.abs(prep.varianceCostPiasters),
            sc.id,
            movIdemKey,
            ctx.actorType,
            movementActorBy,
            nowIso,
          );
        movementIds.push(movId);
      }

      const projectionAfter = rebuildItemCostProjection(ctx.db, prep.itemId, sc.warehouse_id);
      const valuationId = `val_${crypto.randomUUID()}`;

      ctx.db
        .prepare(
          `INSERT INTO stock_valuations (
            id, warehouse_id, item_id, as_of_date, qty_base_units,
            avg_cost_milli_piasters, total_valuation_piasters, reason, journal_entry_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reconciliation', ?, ?)`,
        )
        .run(
          valuationId,
          sc.warehouse_id,
          prep.itemId,
          asOfDate,
          projectionAfter.qtyBaseUnits,
          projectionAfter.avgCostMilliPiasters,
          projectionAfter.totalValuationPiasters,
          journalEntryId,
          nowIso,
        );

      summaries.push({
        item_id: prep.itemId,
        system_qty_base_units: prep.systemQty,
        counted_qty_base_units: prep.countedQty,
        variance_qty_base_units: prep.varianceQty,
        variance_cost_piasters: prep.varianceCostPiasters,
        rebuilt_avg_cost_milli_piasters: projectionAfter.avgCostMilliPiasters,
        valuation_id: valuationId,
      });
    }

    ctx.db
      .prepare(
        `UPDATE stock_counts
         SET docstatus = 1,
             status = 'reconciled',
             approved_by = ?,
             journal_entry_id = ?,
             cost_center_id = ?,
             reconciled_at = ?
         WHERE id = ?`,
      )
      .run(approverId, journalEntryId, costCenterId, nowIso, sc.id);

    return {
      stock_count_id: sc.id,
      warehouse_id: sc.warehouse_id,
      status: 'reconciled',
      docstatus: 1,
      reconciled_at: nowIso,
      cost_center_id: costCenterId,
      journal_entry_id: journalEntryId,
      movement_ids: movementIds,
      items: summaries,
    };
  },
});

// ============================================================
// 5. inventory.stockCount.cancel
// ============================================================
export interface StockCountCancelInput {
  stock_count_id: string;
  cancel_reason: string;
  cancel_date?: string;
}

export interface StockCountCancelOutput {
  stock_count_id: string;
  warehouse_id: string;
  status: 'cancelled';
  docstatus: 2;
  reversed_movement_ids: string[];
  reversal_journal_entry_id: string | null;
  cancel_reason: string;
}

export const inventoryStockCountCancelAction = defineAction<
  StockCountCancelInput,
  StockCountCancelOutput
>({
  name: 'inventory.stockCount.cancel',
  module: 'inventory',
  permissionCode: 'inventory.stock.reconcile',
  description:
    'Cancels a submitted stock count (docstatus 1 -> 2) with immutable reversal stock movements (void_of_movement_id) and GL reversal (reversal_of_entry_id).',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_counts',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.stockCount.cancel');
    return {
      stock_count_id: requireString(obj, 'stock_count_id', 'inventory.stockCount.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'inventory.stockCount.cancel'),
      cancel_date: optionalString(obj, 'cancel_date'),
    };
  },
  getEntityId(input) {
    return input.stock_count_id;
  },
  handler(ctx, input) {
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'inventory.stockCount.cancel');
    ensureV26Schema(ctx.db);

    const sc = ctx.db
      .prepare(
        `SELECT id, warehouse_id, status, docstatus, journal_entry_id, created_at, reconciled_at
         FROM stock_counts
         WHERE id = ?`,
      )
      .get(input.stock_count_id) as unknown as
      | {
          id: string;
          warehouse_id: string;
          status: string;
          docstatus: number;
          journal_entry_id: string | null;
          created_at: string;
          reconciled_at: string | null;
        }
      | undefined;

    if (!sc) {
      throw new Error(`STOCK_COUNT_NOT_FOUND: '${input.stock_count_id}'`);
    }
    if (sc.docstatus === 0) {
      throw new Error(`STOCK_COUNT_NOT_SUBMITTED: cannot cancel draft stock count '${sc.id}'`);
    }
    if (sc.docstatus === 2) {
      throw new Error(`STOCK_COUNT_ALREADY_CANCELLED: '${sc.id}'`);
    }

    const branchId = assertWarehouseBelongsToBranch(ctx.db, sc.warehouse_id);
    const nowIso = new Date().toISOString();
    const reconciledDate = (sc.reconciled_at ?? sc.created_at).slice(0, 10);
    const cancelDate = input.cancel_date ?? nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, branchId, reconciledDate);
    assertInventoryPeriodOpen(ctx.db, branchId, cancelDate);

    const origMovements = ctx.db
      .prepare(
        `SELECT id, item_id, quantity_delta_base_units, unit_cost_milli_piasters, cost_piasters_total
         FROM stock_movements
         WHERE reference_type = 'stock_count'
           AND reference_id = ?
           AND void_of_movement_id IS NULL
         ORDER BY rowid ASC`,
      )
      .all(sc.id) as unknown as Array<{
      id: string;
      item_id: string;
      quantity_delta_base_units: number;
      unit_cost_milli_piasters: number;
      cost_piasters_total: number;
    }>;

    const movementActorBy =
      ctx.actorType === 'user' ? (ctx.actorId ?? 'user_owner_default') : ctx.actorId;
    const reversedMovementIds: string[] = [];

    for (let i = 0; i < origMovements.length; i += 1) {
      const mv = origMovements[i];
      if (!mv) continue;

      const revId = `mov_${crypto.randomUUID()}`;
      const revIdemKey = ctx.dryRun
        ? `dry_sc_cancel_mov_${ctx.idempotencyKey}_${i}`
        : `sc_cancel_mov:${sc.id}:${mv.id}:${i}`;

      ctx.db
        .prepare(
          `INSERT INTO stock_movements (
            id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
            unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
            cost_basis, reference_type, reference_id, void_of_movement_id,
            idempotency_key, actor_type, created_by, created_at
          ) VALUES (?, ?, ?, 'reconciliation_adjustment', ?, ?, ?, 0, 'avg_cost', 'stock_count_cancel', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          revId,
          sc.warehouse_id,
          mv.item_id,
          -Number(mv.quantity_delta_base_units),
          Number(mv.unit_cost_milli_piasters),
          Number(mv.cost_piasters_total),
          sc.id,
          mv.id,
          revIdemKey,
          ctx.actorType,
          movementActorBy,
          nowIso,
        );

      reversedMovementIds.push(revId);
      rebuildItemCostProjection(ctx.db, mv.item_id, sc.warehouse_id);
    }

    let reversalJournalEntryId: string | null = null;
    if (sc.journal_entry_id) {
      const revJe = postInventoryJournalReversal(ctx.db, {
        originalJournalEntryId: sc.journal_entry_id,
        branchId,
        entryDate: cancelDate,
        description: `إلغاء تسوية جرد مخزني ${sc.id} (${input.cancel_reason})`,
        referenceType: 'stock_count_cancel',
        referenceId: sc.id,
        idempotencyKey: ctx.dryRun
          ? `dry_sc_cancel_gl_${ctx.idempotencyKey}`
          : `sc_cancel_gl:${sc.id}`,
        createdBy: ctx.actorId,
      });
      reversalJournalEntryId = revJe.journal_entry_id;
    }

    ctx.db
      .prepare(
        `UPDATE stock_counts
         SET docstatus = 2,
             reversal_journal_entry_id = ?,
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?
         WHERE id = ?`,
      )
      .run(reversalJournalEntryId, input.cancel_reason, ctx.actorId, nowIso, sc.id);

    return {
      stock_count_id: sc.id,
      warehouse_id: sc.warehouse_id,
      status: 'cancelled',
      docstatus: 2,
      reversed_movement_ids: reversedMovementIds,
      reversal_journal_entry_id: reversalJournalEntryId,
      cancel_reason: input.cancel_reason,
    };
  },
});

// ============================================================
// 6. inventory.stockCount.amend
// ============================================================
export interface StockCountAmendInput {
  stock_count_id: string;
  counted_lines?: CountedLineInput[];
  cost_center_id?: string;
}

export interface StockCountAmendOutput {
  stock_count_id: string;
  amended_from: string;
  warehouse_id: string;
  status: 'draft';
  docstatus: 0;
  cost_center_id: string | null;
  line_count: number;
}

export const inventoryStockCountAmendAction = defineAction<
  StockCountAmendInput,
  StockCountAmendOutput
>({
  name: 'inventory.stockCount.amend',
  module: 'inventory',
  permissionCode: 'inventory.stock.reconcile',
  description:
    'Creates a new draft stock count (docstatus=0) referencing a cancelled stock count (docstatus=2) via amended_from.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_counts',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.stockCount.amend');
    let countedLines: CountedLineInput[] | undefined;
    if (obj['counted_lines'] !== undefined && obj['counted_lines'] !== null) {
      const rawLines = parseArrayInput(
        obj['counted_lines'],
        'counted_lines',
        'inventory.stockCount.amend',
      );
      if (rawLines.length === 0) {
        throw new Error('inventory.stockCount.amend.counted_lines must not be empty when provided');
      }
      countedLines = rawLines.map((entry, idx) => {
        const l = asRecord(entry, `counted_line[${idx}]`);
        return {
          item_id: requireString(l, 'item_id', 'counted_line'),
          counted_qty_base_units: requireInt(l, 'counted_qty_base_units', 'counted_line'),
        };
      });
    }

    return {
      stock_count_id: requireString(obj, 'stock_count_id', 'inventory.stockCount.amend'),
      counted_lines: countedLines,
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.stock_count_id;
  },
  handler(ctx, input) {
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'inventory.stockCount.amend');
    ensureV26Schema(ctx.db);

    const orig = ctx.db
      .prepare(
        `SELECT id, warehouse_id, counted_by, approved_by, docstatus, cost_center_id
         FROM stock_counts
         WHERE id = ?`,
      )
      .get(input.stock_count_id) as unknown as
      | {
          id: string;
          warehouse_id: string;
          counted_by: string;
          approved_by: string | null;
          docstatus: number;
          cost_center_id: string | null;
        }
      | undefined;

    if (!orig) {
      throw new Error(`STOCK_COUNT_NOT_FOUND: '${input.stock_count_id}'`);
    }
    if (orig.docstatus !== 2) {
      throw new Error(
        `AMEND_REQUIRES_CANCELLED_DOCUMENT: stock count '${orig.id}' must be cancelled (docstatus=2) before amending`,
      );
    }

    const branchId = assertWarehouseBelongsToBranch(ctx.db, orig.warehouse_id);
    const costCenterId = input.cost_center_id
      ? validateInventoryCostCenterId(ctx.db, input.cost_center_id)
      : (orig.cost_center_id ?? resolveDefaultInventoryCostCenterId(ctx.db, branchId));

    const sourceLines: CountedLineInput[] =
      input.counted_lines ??
      (
        ctx.db
          .prepare(
            `SELECT item_id, counted_qty_base_units
             FROM stock_count_lines
             WHERE stock_count_id = ?
             ORDER BY rowid ASC`,
          )
          .all(orig.id) as unknown as Array<{
          item_id: string;
          counted_qty_base_units: number;
        }>
      ).map((row) => ({
        item_id: row.item_id,
        counted_qty_base_units: Number(row.counted_qty_base_units),
      }));

    const newStockCountId = `cnt_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const countedBy = ctx.actorId ?? orig.counted_by;

    ctx.db
      .prepare(
        `INSERT INTO stock_counts (
          id, warehouse_id, status, counted_by, approved_by, journal_entry_id,
          idempotency_key, created_at, reconciled_at, docstatus, amended_from, cost_center_id
        ) VALUES (?, ?, 'draft', ?, ?, NULL, ?, ?, NULL, 0, ?, ?)`,
      )
      .run(
        newStockCountId,
        orig.warehouse_id,
        countedBy,
        orig.approved_by,
        `cnt_amend_${ctx.idempotencyKey}`,
        nowIso,
        orig.id,
        costCenterId,
      );

    for (const line of sourceLines) {
      const whCost = getWarehouseItemCost(ctx.db, orig.warehouse_id, line.item_id);
      const qtyRow = ctx.db
        .prepare(
          `SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty
           FROM stock_movements
           WHERE warehouse_id = ? AND item_id = ?`,
        )
        .get(orig.warehouse_id, line.item_id) as { qty: number } | undefined;
      const systemQty = Number(qtyRow?.qty ?? 0);
      const varianceQty = line.counted_qty_base_units - systemQty;
      const varianceCostPiasters = Math.round((varianceQty * whCost.avgCostMilliPiasters) / 1000);

      ctx.db
        .prepare(
          `INSERT INTO stock_count_lines (
            id, stock_count_id, item_id, system_qty_base_units, counted_qty_base_units,
            variance_qty_base_units, variance_cost_piasters
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `cntl_${crypto.randomUUID()}`,
          newStockCountId,
          line.item_id,
          systemQty,
          line.counted_qty_base_units,
          varianceQty,
          varianceCostPiasters,
        );
    }

    return {
      stock_count_id: newStockCountId,
      amended_from: orig.id,
      warehouse_id: orig.warehouse_id,
      status: 'draft',
      docstatus: 0,
      cost_center_id: costCenterId,
      line_count: sourceLines.length,
    };
  },
});

// ============================================================
// 7. inventory.warehouseCost.list
// ============================================================
export interface WarehouseCostListInput {
  branch_id?: string;
  warehouse_id?: string;
  item_id?: string;
}

export interface WarehouseCostEntry {
  warehouse_id: string;
  warehouse_name: string;
  branch_id: string;
  item_id: string;
  sku: string;
  item_name: string;
  base_unit: string;
  qty_base_units: number;
  avg_cost_milli_piasters: number | null;
  cost_remainder_milli_piasters: number;
  total_valuation_piasters: number | null;
  updated_at: string;
}

export interface WarehouseCostListOutput {
  count: number;
  costs: WarehouseCostEntry[];
}

export const inventoryWarehouseCostListAction = defineAction<
  WarehouseCostListInput,
  WarehouseCostListOutput
>({
  name: 'inventory.warehouseCost.list',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  description:
    'Returns per-warehouse moving-average valuation rows from warehouse_item_costs with RBAC cost redaction.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'warehouse_item_costs',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'inventory.warehouseCost.list');
    return {
      branch_id: optionalString(obj, 'branch_id'),
      warehouse_id: optionalString(obj, 'warehouse_id'),
      item_id: optionalString(obj, 'item_id'),
    };
  },
  getEntityId: (input) => input.warehouse_id ?? input.branch_id ?? 'warehouse_item_costs',
  handler(ctx, input) {
    const canViewCost = canActorViewItemCost(
      ctx.db,
      ctx.actorType,
      ctx.actorId,
      ctx.subjectUserId,
    );

    const clauses: string[] = [];
    const params: string[] = [];
    if (input.branch_id) {
      clauses.push('w.branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.warehouse_id) {
      clauses.push('w.id = ?');
      params.push(input.warehouse_id);
    }
    if (input.item_id) {
      clauses.push('i.id = ?');
      params.push(input.item_id);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    if (isV26SchemaApplied(ctx.db)) {
      const rows = ctx.db
        .prepare(
          `SELECT wic.warehouse_id, w.name AS warehouse_name, w.branch_id,
                  wic.item_id, i.sku, i.name AS item_name, i.base_unit,
                  wic.qty_base_units, wic.avg_cost_milli_piasters,
                  wic.cost_remainder_milli_piasters, wic.total_valuation_piasters,
                  wic.updated_at
           FROM warehouse_item_costs wic
           JOIN warehouses w ON w.id = wic.warehouse_id
           JOIN items i ON i.id = wic.item_id
           ${whereSql}
           ORDER BY w.name ASC, i.sku ASC`,
        )
        .all(...params) as unknown as Array<{
        warehouse_id: string;
        warehouse_name: string;
        branch_id: string;
        item_id: string;
        sku: string;
        item_name: string;
        base_unit: string;
        qty_base_units: number;
        avg_cost_milli_piasters: number;
        cost_remainder_milli_piasters: number;
        total_valuation_piasters: number;
        updated_at: string;
      }>;

      const costs: WarehouseCostEntry[] = rows.map((row) => ({
        warehouse_id: row.warehouse_id,
        warehouse_name: row.warehouse_name,
        branch_id: row.branch_id,
        item_id: row.item_id,
        sku: row.sku,
        item_name: row.item_name,
        base_unit: row.base_unit,
        qty_base_units: Number(row.qty_base_units),
        avg_cost_milli_piasters: canViewCost ? Number(row.avg_cost_milli_piasters) : null,
        cost_remainder_milli_piasters: Number(row.cost_remainder_milli_piasters),
        total_valuation_piasters: canViewCost ? Number(row.total_valuation_piasters) : null,
        updated_at: row.updated_at,
      }));

      return { count: costs.length, costs };
    }

    const legacyRows = ctx.db
      .prepare(
        `SELECT sm.warehouse_id, w.name AS warehouse_name, w.branch_id,
                sm.item_id, i.sku, i.name AS item_name, i.base_unit,
                COALESCE(SUM(sm.quantity_delta_base_units), 0) AS qty_base_units,
                i.avg_cost_milli_piasters,
                i.cost_remainder_milli_piasters,
                COALESCE(SUM(CASE WHEN sm.quantity_delta_base_units >= 0 THEN sm.cost_piasters_total ELSE -sm.cost_piasters_total END), 0) AS total_valuation_piasters,
                MAX(sm.created_at) AS updated_at
         FROM stock_movements sm
         JOIN warehouses w ON w.id = sm.warehouse_id
         JOIN items i ON i.id = sm.item_id
         ${whereSql}
         GROUP BY sm.warehouse_id, w.name, w.branch_id, sm.item_id, i.sku, i.name, i.base_unit,
                  i.avg_cost_milli_piasters, i.cost_remainder_milli_piasters
         ORDER BY w.name ASC, i.sku ASC`,
      )
      .all(...params) as unknown as Array<{
      warehouse_id: string;
      warehouse_name: string;
      branch_id: string;
      item_id: string;
      sku: string;
      item_name: string;
      base_unit: string;
      qty_base_units: number;
      avg_cost_milli_piasters: number;
      cost_remainder_milli_piasters: number;
      total_valuation_piasters: number;
      updated_at: string;
    }>;

    const costs: WarehouseCostEntry[] = legacyRows.map((row) => ({
      warehouse_id: row.warehouse_id,
      warehouse_name: row.warehouse_name,
      branch_id: row.branch_id,
      item_id: row.item_id,
      sku: row.sku,
      item_name: row.item_name,
      base_unit: row.base_unit,
      qty_base_units: Number(row.qty_base_units),
      avg_cost_milli_piasters: canViewCost ? Number(row.avg_cost_milli_piasters) : null,
      cost_remainder_milli_piasters: Number(row.cost_remainder_milli_piasters),
      total_valuation_piasters: canViewCost ? Number(row.total_valuation_piasters) : null,
      updated_at: row.updated_at,
    }));

    return { count: costs.length, costs };
  },
});
