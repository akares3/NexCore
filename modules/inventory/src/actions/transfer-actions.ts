import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertOwnerOrDelegatedCapability,
  defineAction,
  type ActionTransactionContext,
} from '@nexcore/core';
import { ensureV26Schema, isV26SchemaApplied } from '@nexcore/database';
import { getWarehouseItemCost, rebuildItemCostProjection } from '../costing-engine.js';
import { canActorViewItemCost, computeLowStockSummary } from '../stock-parity.js';
import {
  assertInventoryPeriodOpen,
  postBalancedInventoryJournalEntry,
  postInventoryJournalReversal,
  resolveDefaultInventoryCostCenterId,
  validateInventoryCostCenterId,
} from './gl-helper.js';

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

function optionalBool(obj: Record<string, unknown>, field: string): boolean {
  const raw = obj[field];
  return raw === true || raw === 1 || raw === '1' || raw === 'true';
}

interface WarehouseRow {
  id: string;
  branch_id: string;
  name: string;
  branch_name: string;
  is_default_prep_warehouse: number;
  is_active: number;
}

interface ItemRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string;
  base_unit: string;
  sale_price_piasters: number;
  avg_cost_milli_piasters: number | null;
  reorder_level_base_units: number;
}

interface SqlTransferRow {
  id: string;
  transfer_number: string;
  from_warehouse_id: string;
  from_branch_id: string;
  to_warehouse_id: string;
  to_branch_id: string;
  status: 'draft' | 'in_transit' | 'received' | 'received_with_variance' | 'cancelled';
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  shortage_cost_center_id: string | null;
  notes: string | null;
  receive_notes: string | null;
  cancel_reason: string | null;
  dispatched_by: string | null;
  dispatched_at: string | null;
  received_by: string | null;
  received_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  dispatch_journal_entry_id: string | null;
  receive_journal_entry_id: string | null;
  shortage_journal_entry_id: string | null;
  cancel_journal_entry_id: string | null;
  created_by: string | null;
  created_at: string;
}

interface SqlTransferLineRow {
  id: string;
  transfer_id: string;
  item_id: string;
  dispatched_quantity_base_units: number;
  received_quantity_base_units: number;
  shortage_quantity_base_units: number;
  unit_cost_milli_piasters: number;
  dispatched_cost_piasters: number;
  received_cost_piasters: number;
}

export interface TransferLineRecord {
  item_id: string;
  dispatched_quantity_base_units: number;
  received_quantity_base_units: number;
  shortage_quantity_base_units: number;
  unit_cost_milli_piasters: number;
  dispatched_cost_piasters?: number;
  received_cost_piasters?: number;
}

export interface StockTransferRecord {
  transfer_id: string;
  transfer_number?: string;
  from_warehouse_id: string;
  from_branch_id: string;
  to_warehouse_id: string;
  to_branch_id: string;
  status: 'draft' | 'in_transit' | 'received' | 'received_with_variance' | 'cancelled';
  docstatus?: 0 | 1 | 2;
  amended_from?: string | null;
  shortage_cost_center_id?: string | null;
  items: TransferLineRecord[];
  notes: string | null;
  receive_notes: string | null;
  cancel_reason?: string | null;
  dispatched_by: string | null;
  dispatched_at: string;
  received_by: string | null;
  received_at: string | null;
  cancelled_by?: string | null;
  cancelled_at?: string | null;
  dispatch_journal_entry_id?: string | null;
  receive_journal_entry_id?: string | null;
  shortage_journal_entry_id?: string | null;
  cancel_journal_entry_id?: string | null;
}

export interface TransferDispatchInput {
  transfer_id?: string;
  from_warehouse_id: string;
  to_warehouse_id: string;
  items: Array<{ item_id: string; quantity_base_units: number }>;
  notes?: string;
  save_as_draft?: boolean;
  shortage_cost_center_id?: string;
}

export interface TransferDispatchOutput {
  transfer_id: string;
  transfer_number?: string;
  status: 'draft' | 'in_transit';
  docstatus: 0 | 1;
  from_warehouse_id: string;
  to_warehouse_id: string;
  total_units_dispatched: number;
  movement_ids: string[];
  dispatch_journal_entry_id: string | null;
  shortage_cost_center_id?: string | null;
}

export interface TransferSubmitInput {
  transfer_id: string;
  shortage_cost_center_id?: string;
  notes?: string;
}

export interface TransferSubmitOutput {
  transfer_id: string;
  transfer_number: string;
  status: 'in_transit';
  docstatus: 1;
  from_warehouse_id: string;
  to_warehouse_id: string;
  total_units_dispatched: number;
  movement_ids: string[];
  dispatch_journal_entry_id: string | null;
  shortage_cost_center_id: string | null;
}

export interface TransferConfirmReceiveInput {
  transfer_id: string;
  received_items?: Array<{ item_id: string; received_quantity_base_units: number }>;
  notes?: string;
  shortage_cost_center_id?: string;
}

export interface TransferConfirmReceiveOutput {
  transfer_id: string;
  status: 'received' | 'received_with_variance';
  to_warehouse_id: string;
  total_units_received: number;
  total_shortage_units: number;
  movement_ids: string[];
  receive_journal_entry_id: string | null;
  shortage_journal_entry_id: string | null;
  shortage_cost_piasters?: number;
  shortage_cost_center_id?: string | null;
}

export interface TransferCancelInput {
  transfer_id: string;
  cancel_reason: string;
}

export interface TransferCancelOutput {
  transfer_id: string;
  status: 'cancelled';
  docstatus: 2;
  reversed_movement_ids: string[];
  cancel_journal_entry_id: string | null;
  cancel_reason: string;
}

export interface TransferAmendInput {
  transfer_id: string;
  items?: Array<{ item_id: string; quantity_base_units: number }>;
  notes?: string;
  shortage_cost_center_id?: string;
}

export interface TransferAmendOutput {
  transfer_id: string;
  transfer_number: string;
  amended_from: string;
  status: 'draft';
  docstatus: 0;
  from_warehouse_id: string;
  to_warehouse_id: string;
  line_count: number;
  shortage_cost_center_id: string | null;
}

export interface BranchMatrixInput {
  branch_id?: string;
  warehouse_id?: string;
  search?: string;
  category_id?: string;
  low_stock_only?: boolean;
}

export interface WarehouseDescriptor {
  warehouse_id: string;
  warehouse_name: string;
  branch_id: string;
  branch_name: string;
  is_default_prep_warehouse: boolean;
}

export interface ItemWarehouseStockCell {
  warehouse_id: string;
  warehouse_name: string;
  branch_id: string;
  branch_name: string;
  on_hand_base_units: number;
  in_transit_in_base_units: number;
  is_low_stock: boolean;
  avg_cost_milli_piasters?: number | null;
}

export interface BranchMatrixItemRow {
  item_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string;
  base_unit: string;
  sale_price_piasters: number;
  avg_cost_milli_piasters: number | null;
  reorder_level_base_units: number;
  total_on_hand_base_units: number;
  total_in_transit_base_units: number;
  is_low_stock: boolean;
  low_stock_warehouse_ids: string[];
  by_warehouse: ItemWarehouseStockCell[];
}

export interface BranchMatrixOutput {
  warehouses: WarehouseDescriptor[];
  items: BranchMatrixItemRow[];
  low_stock_item_count: number;
  in_transit_transfers_count: number;
}

function getWarehouseOrThrow(db: DatabaseSync, warehouseId: string): WarehouseRow {
  const row = db
    .prepare(
      `SELECT w.id, w.branch_id, w.name, b.name AS branch_name,
              w.is_default_prep_warehouse, w.is_active
       FROM warehouses w
       JOIN branches b ON b.id = w.branch_id
       WHERE w.id = ?`,
    )
    .get(warehouseId) as unknown as WarehouseRow | undefined;

  if (!row || row.is_active !== 1) {
    throw new Error(`WAREHOUSE_NOT_FOUND_OR_INACTIVE: '${warehouseId}'`);
  }
  return row;
}

function getWarehouseItemOnHand(db: DatabaseSync, warehouseId: string, itemId: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty
       FROM stock_movements
       WHERE warehouse_id = ? AND item_id = ?`,
    )
    .get(warehouseId, itemId) as unknown as { qty: number } | undefined;
  return Number(row?.qty ?? 0);
}

function generateNextTransferNumber(db: DatabaseSync, datePart: string): string {
  const ym = datePart.slice(0, 7).replace('-', '');
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM stock_transfers')
    .get() as unknown as { cnt: number } | undefined;
  let seq = Number(countRow?.cnt ?? 0) + 1;
  let candidate = `TRF-${ym}-${String(seq).padStart(6, '0')}`;
  while (
    db.prepare('SELECT 1 FROM stock_transfers WHERE transfer_number = ?').get(candidate) !==
    undefined
  ) {
    seq += 1;
    candidate = `TRF-${ym}-${String(seq).padStart(6, '0')}`;
  }
  return candidate;
}

function generateAmendedTransferNumber(
  db: DatabaseSync,
  originalNumber: string,
  isAlreadyAmended: boolean,
): string {
  const baseMatch = isAlreadyAmended ? /^(.*?)-(\d+)$/.exec(originalNumber) : null;
  const base = baseMatch?.[1] ?? originalNumber;
  let rev = baseMatch?.[2] ? Number.parseInt(baseMatch[2], 10) + 1 : 1;
  let candidate = `${base}-${String(rev)}`;
  while (
    db.prepare('SELECT 1 FROM stock_transfers WHERE transfer_number = ?').get(candidate) !==
    undefined
  ) {
    rev += 1;
    candidate = `${base}-${String(rev)}`;
  }
  return candidate;
}

function buildTransferRecordFromSql(
  row: SqlTransferRow,
  lines: SqlTransferLineRow[],
): StockTransferRecord {
  return {
    transfer_id: row.id,
    transfer_number: row.transfer_number,
    from_warehouse_id: row.from_warehouse_id,
    from_branch_id: row.from_branch_id,
    to_warehouse_id: row.to_warehouse_id,
    to_branch_id: row.to_branch_id,
    status: row.status,
    docstatus: row.docstatus,
    amended_from: row.amended_from,
    shortage_cost_center_id: row.shortage_cost_center_id,
    items: lines.map((l) => ({
      item_id: l.item_id,
      dispatched_quantity_base_units: Number(l.dispatched_quantity_base_units),
      received_quantity_base_units: Number(l.received_quantity_base_units),
      shortage_quantity_base_units: Number(l.shortage_quantity_base_units),
      unit_cost_milli_piasters: Number(l.unit_cost_milli_piasters),
      dispatched_cost_piasters: Number(l.dispatched_cost_piasters),
      received_cost_piasters: Number(l.received_cost_piasters),
    })),
    notes: row.notes,
    receive_notes: row.receive_notes,
    cancel_reason: row.cancel_reason,
    dispatched_by: row.dispatched_by,
    dispatched_at: row.dispatched_at ?? row.created_at,
    received_by: row.received_by,
    received_at: row.received_at,
    cancelled_by: row.cancelled_by,
    cancelled_at: row.cancelled_at,
    dispatch_journal_entry_id: row.dispatch_journal_entry_id,
    receive_journal_entry_id: row.receive_journal_entry_id,
    shortage_journal_entry_id: row.shortage_journal_entry_id,
    cancel_journal_entry_id: row.cancel_journal_entry_id,
  };
}

function mirrorTransferToSettings(
  db: DatabaseSync,
  record: StockTransferRecord,
  updatedAt: string,
): void {
  db.prepare(
    `INSERT OR REPLACE INTO settings (key, branch_id, value_json, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run(
    `stock_transfer:${record.transfer_id}`,
    record.from_branch_id,
    JSON.stringify(record),
    updatedAt,
  );
}

function loadSqlTransferWithLines(
  db: DatabaseSync,
  transferId: string,
): { header: SqlTransferRow; lines: SqlTransferLineRow[] } | null {
  const header = db
    .prepare(
      `SELECT id, transfer_number, from_warehouse_id, from_branch_id, to_warehouse_id, to_branch_id,
              status, docstatus, amended_from, shortage_cost_center_id, notes, receive_notes,
              cancel_reason, dispatched_by, dispatched_at, received_by, received_at,
              cancelled_by, cancelled_at, dispatch_journal_entry_id, receive_journal_entry_id,
              shortage_journal_entry_id, cancel_journal_entry_id, created_by, created_at
       FROM stock_transfers
       WHERE id = ?`,
    )
    .get(transferId) as unknown as SqlTransferRow | undefined;
  if (!header) {
    return null;
  }
  const lines = db
    .prepare(
      `SELECT id, transfer_id, item_id, dispatched_quantity_base_units,
              received_quantity_base_units, shortage_quantity_base_units,
              unit_cost_milli_piasters, dispatched_cost_piasters, received_cost_piasters
       FROM stock_transfer_lines
       WHERE transfer_id = ?
       ORDER BY rowid ASC`,
    )
    .all(transferId) as unknown as SqlTransferLineRow[];
  return { header, lines };
}

function loadAllTransfers(db: DatabaseSync): StockTransferRecord[] {
  if (isV26SchemaApplied(db)) {
    const headers = db
      .prepare(
        `SELECT id, transfer_number, from_warehouse_id, from_branch_id, to_warehouse_id, to_branch_id,
                status, docstatus, amended_from, shortage_cost_center_id, notes, receive_notes,
                cancel_reason, dispatched_by, dispatched_at, received_by, received_at,
                cancelled_by, cancelled_at, dispatch_journal_entry_id, receive_journal_entry_id,
                shortage_journal_entry_id, cancel_journal_entry_id, created_by, created_at
         FROM stock_transfers
         ORDER BY COALESCE(dispatched_at, created_at) DESC, rowid DESC`,
      )
      .all() as unknown as SqlTransferRow[];

    const lineStmt = db.prepare(
      `SELECT id, transfer_id, item_id, dispatched_quantity_base_units,
              received_quantity_base_units, shortage_quantity_base_units,
              unit_cost_milli_piasters, dispatched_cost_piasters, received_cost_piasters
       FROM stock_transfer_lines
       WHERE transfer_id = ?
       ORDER BY rowid ASC`,
    );

    return headers.map((header) => {
      const lines = lineStmt.all(header.id) as unknown as SqlTransferLineRow[];
      return buildTransferRecordFromSql(header, lines);
    });
  }

  const rows = db
    .prepare("SELECT value_json FROM settings WHERE key LIKE 'stock_transfer:%'")
    .all() as unknown as Array<{ value_json: string }>;

  return rows.map((r) => JSON.parse(r.value_json) as StockTransferRecord);
}

interface ExecutedTransferDispatchResult {
  transferId: string;
  transferNumber: string;
  totalUnitsDispatched: number;
  movementIds: string[];
  dispatchJournalEntryId: string | null;
  shortageCostCenterId: string | null;
}

function executeTransferDispatchCore(params: {
  ctx: ActionTransactionContext;
  transferId: string;
  transferNumber: string;
  fromWh: WarehouseRow;
  toWh: WarehouseRow;
  items: Array<{ item_id: string; quantity_base_units: number }>;
  notes: string | null;
  shortageCostCenterId: string | null;
  isExistingDraft: boolean;
  amendedFrom: string | null;
}): ExecutedTransferDispatchResult {
  const { ctx, transferId, transferNumber, fromWh, toWh } = params;
  const nowIso = new Date().toISOString();
  const todayDate = nowIso.slice(0, 10);

  assertInventoryPeriodOpen(ctx.db, fromWh.branch_id, todayDate);
  assertInventoryPeriodOpen(ctx.db, toWh.branch_id, todayDate);

  const resolvedShortageCcId = params.shortageCostCenterId
    ? validateInventoryCostCenterId(ctx.db, params.shortageCostCenterId)
    : resolveDefaultInventoryCostCenterId(ctx.db, toWh.branch_id);

  const movementIds: string[] = [];
  const preparedLines: Array<{
    itemId: string;
    dispatchedQty: number;
    unitCostMilli: number;
    dispatchedCostPiasters: number;
  }> = [];
  const seenDispatchItems = new Set<string>();
  let totalDispatched = 0;
  let totalDispatchedCostPiasters = 0;
  const movementActorBy =
    ctx.actorType === 'user' ? (ctx.actorId ?? 'user_owner_default') : ctx.actorId;

  for (let i = 0; i < params.items.length; i += 1) {
    const lineInput = params.items[i];
    if (!lineInput) continue;

    if (seenDispatchItems.has(lineInput.item_id)) {
      throw new Error(
        `DUPLICATE_TRANSFER_ITEM: duplicate item_id '${lineInput.item_id}' in transfer dispatch`,
      );
    }
    seenDispatchItems.add(lineInput.item_id);

    const item = ctx.db
      .prepare('SELECT id FROM items WHERE id = ? AND is_active = 1')
      .get(lineInput.item_id) as unknown as { id: string } | undefined;
    if (!item) {
      throw new Error(`ITEM_NOT_FOUND_OR_INACTIVE: '${lineInput.item_id}'`);
    }

    const currentOnHand = getWarehouseItemOnHand(ctx.db, fromWh.id, item.id);
    if (currentOnHand < lineInput.quantity_base_units) {
      throw new Error(
        `INSUFFICIENT_STOCK_FOR_TRANSFER: item '${item.id}' has ${currentOnHand} in '${fromWh.id}', requested ${lineInput.quantity_base_units}`,
      );
    }

    // Read unit cost strictly from Source Warehouse's per-warehouse moving average
    const sourceCost = getWarehouseItemCost(ctx.db, fromWh.id, item.id);
    const unitCostMilli = Math.max(0, sourceCost.avgCostMilliPiasters);
    const costPiasters = Math.max(
      0,
      Math.round((unitCostMilli * lineInput.quantity_base_units) / 1000),
    );
    const movId = `mov_${crypto.randomUUID()}`;
    const movIdemKey = ctx.dryRun
      ? `dry_${ctx.idempotencyKey}_out_${i}`
      : `trf_out:${transferId}:${item.id}:${i}`;

    ctx.db
      .prepare(
        `INSERT INTO stock_movements (
          id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
          unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
          cost_basis, reference_type, reference_id, void_of_movement_id,
          idempotency_key, actor_type, created_by, created_at
        ) VALUES (?, ?, ?, 'transfer_out', ?, ?, ?, 0, 'avg_cost', 'stock_transfer', ?, NULL, ?, ?, ?, ?)`,
      )
      .run(
        movId,
        fromWh.id,
        item.id,
        -lineInput.quantity_base_units,
        unitCostMilli,
        costPiasters,
        transferId,
        movIdemKey,
        ctx.actorType,
        movementActorBy,
        nowIso,
      );

    rebuildItemCostProjection(ctx.db, item.id, fromWh.id);

    movementIds.push(movId);
    totalDispatched += lineInput.quantity_base_units;
    totalDispatchedCostPiasters += costPiasters;
    preparedLines.push({
      itemId: item.id,
      dispatchedQty: lineInput.quantity_base_units,
      unitCostMilli,
      dispatchedCostPiasters: costPiasters,
    });
  }

  // Post DR 1220 stock_in_transit / CR 1210 inventory_asset on source branch for EVERY transfer
  // (both same-branch AND cross-branch) whenever dispatched cost > 0.
  let dispatchJournalEntryId: string | null = null;
  if (totalDispatchedCostPiasters > 0) {
    const dispatchJe = postBalancedInventoryJournalEntry(ctx.db, {
      branchId: fromWh.branch_id,
      entryDate: todayDate,
      description: `صرف تحويل مخزني ${transferNumber} (${fromWh.name} ← ${toWh.name})`,
      referenceType: 'stock_transfer',
      referenceId: transferId,
      idempotencyKey: ctx.dryRun
        ? `dry_trf_disp_${ctx.idempotencyKey}`
        : `trf_disp_gl:${transferId}`,
      createdBy: ctx.actorId,
      lines: [
        {
          system_role: 'stock_in_transit',
          debit_piasters: totalDispatchedCostPiasters,
          credit_piasters: 0,
          memo: `بضاعة بالطريق تحويل ${transferNumber} إلى ${toWh.name}`,
        },
        {
          system_role: 'inventory_asset',
          debit_piasters: 0,
          credit_piasters: totalDispatchedCostPiasters,
          memo: `صرف مخزون تحويل ${transferNumber} من ${fromWh.name}`,
        },
      ],
    });
    dispatchJournalEntryId = dispatchJe.journal_entry_id;
  }

  if (params.isExistingDraft) {
    ctx.db
      .prepare(
        `UPDATE stock_transfers
         SET status = 'in_transit',
             docstatus = 1,
             shortage_cost_center_id = ?,
             notes = ?,
             dispatched_by = ?,
             dispatched_at = ?,
             dispatch_journal_entry_id = ?
         WHERE id = ?`,
      )
      .run(
        resolvedShortageCcId,
        params.notes,
        ctx.actorId,
        nowIso,
        dispatchJournalEntryId,
        transferId,
      );

    const updateLineStmt = ctx.db.prepare(
      `UPDATE stock_transfer_lines
       SET unit_cost_milli_piasters = ?,
           dispatched_cost_piasters = ?,
           received_quantity_base_units = 0,
           shortage_quantity_base_units = 0,
           received_cost_piasters = 0
       WHERE transfer_id = ? AND item_id = ?`,
    );
    for (const line of preparedLines) {
      updateLineStmt.run(
        line.unitCostMilli,
        line.dispatchedCostPiasters,
        transferId,
        line.itemId,
      );
    }
  } else {
    ctx.db
      .prepare(
        `INSERT INTO stock_transfers (
          id, transfer_number, from_warehouse_id, from_branch_id, to_warehouse_id, to_branch_id,
          status, docstatus, amended_from, shortage_cost_center_id, notes, receive_notes,
          cancel_reason, dispatched_by, dispatched_at, received_by, received_at,
          cancelled_by, cancelled_at, dispatch_journal_entry_id, receive_journal_entry_id,
          shortage_journal_entry_id, cancel_journal_entry_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'in_transit', 1, ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, NULL, NULL, ?, ?, ?)`,
      )
      .run(
        transferId,
        transferNumber,
        fromWh.id,
        fromWh.branch_id,
        toWh.id,
        toWh.branch_id,
        params.amendedFrom,
        resolvedShortageCcId,
        params.notes,
        ctx.actorId,
        nowIso,
        dispatchJournalEntryId,
        ctx.dryRun ? `dry_trf:${ctx.idempotencyKey}` : `trf:${ctx.idempotencyKey}`,
        ctx.actorId,
        nowIso,
      );

    const insertLineStmt = ctx.db.prepare(
      `INSERT INTO stock_transfer_lines (
        id, transfer_id, item_id, dispatched_quantity_base_units,
        received_quantity_base_units, shortage_quantity_base_units,
        unit_cost_milli_piasters, dispatched_cost_piasters, received_cost_piasters
      ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, 0)`,
    );
    for (const line of preparedLines) {
      insertLineStmt.run(
        `stfl_${crypto.randomUUID()}`,
        transferId,
        line.itemId,
        line.dispatchedQty,
        line.unitCostMilli,
        line.dispatchedCostPiasters,
      );
    }
  }

  const loaded = loadSqlTransferWithLines(ctx.db, transferId);
  if (loaded) {
    mirrorTransferToSettings(
      ctx.db,
      buildTransferRecordFromSql(loaded.header, loaded.lines),
      nowIso,
    );
  }

  return {
    transferId,
    transferNumber,
    totalUnitsDispatched: totalDispatched,
    movementIds,
    dispatchJournalEntryId,
    shortageCostCenterId: resolvedShortageCcId,
  };
}

export const inventoryTransferDispatchAction = defineAction<
  TransferDispatchInput,
  TransferDispatchOutput
>({
  name: 'inventory.transfer.dispatch',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description:
    'Step 1 of 2-step stock transfer: saves draft (docstatus=0) or dispatches transfer_out from source warehouse through 1220 stock_in_transit.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_transfer',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.transfer.dispatch');
    const rawItems = parseArrayInput(obj['items'], 'items', 'inventory.transfer.dispatch');
    if (rawItems.length === 0) {
      throw new Error('inventory.transfer.dispatch.items must not be empty');
    }
    const items = rawItems.map((entry, idx) => {
      const rec = asRecord(entry, `items[${idx}]`);
      const qty = requireInt(rec, 'quantity_base_units', `items[${idx}]`);
      if (qty <= 0) {
        throw new Error(`items[${idx}].quantity_base_units must be > 0`);
      }
      return {
        item_id: requireString(rec, 'item_id', `items[${idx}]`),
        quantity_base_units: qty,
      };
    });

    return {
      transfer_id: optionalString(obj, 'transfer_id'),
      from_warehouse_id: requireString(obj, 'from_warehouse_id', 'inventory.transfer.dispatch'),
      to_warehouse_id: requireString(obj, 'to_warehouse_id', 'inventory.transfer.dispatch'),
      items,
      notes: optionalString(obj, 'notes'),
      save_as_draft: optionalBool(obj, 'save_as_draft'),
      shortage_cost_center_id: optionalString(obj, 'shortage_cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.transfer_id;
  },
  handler(ctx, input) {
    if (input.from_warehouse_id === input.to_warehouse_id) {
      throw new Error('TRANSFER_SAME_WAREHOUSE: source and destination warehouses must differ');
    }

    ensureV26Schema(ctx.db);

    const fromWh = getWarehouseOrThrow(ctx.db, input.from_warehouse_id);
    const toWh = getWarehouseOrThrow(ctx.db, input.to_warehouse_id);
    const nowIso = new Date().toISOString();
    const todayDate = nowIso.slice(0, 10);

    const transferId = input.transfer_id ?? `trf_${crypto.randomUUID()}`;
    const existingSql = ctx.db
      .prepare('SELECT id FROM stock_transfers WHERE id = ?')
      .get(transferId) as unknown as { id: string } | undefined;
    if (existingSql) {
      throw new Error(`TRANSFER_ALREADY_EXISTS: '${transferId}'`);
    }

    const transferNumber = generateNextTransferNumber(ctx.db, todayDate);

    if (input.save_as_draft) {
      const resolvedShortageCcId = input.shortage_cost_center_id
        ? validateInventoryCostCenterId(ctx.db, input.shortage_cost_center_id)
        : resolveDefaultInventoryCostCenterId(ctx.db, toWh.branch_id);

      const seenItems = new Set<string>();
      const draftLines: Array<{
        itemId: string;
        qty: number;
        unitCostMilli: number;
        estimatedCostPiasters: number;
      }> = [];

      for (const lineInput of input.items) {
        if (seenItems.has(lineInput.item_id)) {
          throw new Error(
            `DUPLICATE_TRANSFER_ITEM: duplicate item_id '${lineInput.item_id}' in transfer draft`,
          );
        }
        seenItems.add(lineInput.item_id);

        const item = ctx.db
          .prepare('SELECT id FROM items WHERE id = ? AND is_active = 1')
          .get(lineInput.item_id) as unknown as { id: string } | undefined;
        if (!item) {
          throw new Error(`ITEM_NOT_FOUND_OR_INACTIVE: '${lineInput.item_id}'`);
        }

        const sourceCost = getWarehouseItemCost(ctx.db, fromWh.id, item.id);
        const unitCostMilli = Math.max(0, sourceCost.avgCostMilliPiasters);
        const estimatedCost = Math.max(
          0,
          Math.round((unitCostMilli * lineInput.quantity_base_units) / 1000),
        );
        draftLines.push({
          itemId: item.id,
          qty: lineInput.quantity_base_units,
          unitCostMilli,
          estimatedCostPiasters: estimatedCost,
        });
      }

      ctx.db
        .prepare(
          `INSERT INTO stock_transfers (
            id, transfer_number, from_warehouse_id, from_branch_id, to_warehouse_id, to_branch_id,
            status, docstatus, amended_from, shortage_cost_center_id, notes, receive_notes,
            cancel_reason, dispatched_by, dispatched_at, received_by, received_at,
            cancelled_by, cancelled_at, dispatch_journal_entry_id, receive_journal_entry_id,
            shortage_journal_entry_id, cancel_journal_entry_id, idempotency_key, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'draft', 0, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)`,
        )
        .run(
          transferId,
          transferNumber,
          fromWh.id,
          fromWh.branch_id,
          toWh.id,
          toWh.branch_id,
          resolvedShortageCcId,
          input.notes ?? null,
          ctx.dryRun ? `dry_trf:${ctx.idempotencyKey}` : `trf:${ctx.idempotencyKey}`,
          ctx.actorId,
          nowIso,
        );

      const insertLineStmt = ctx.db.prepare(
        `INSERT INTO stock_transfer_lines (
          id, transfer_id, item_id, dispatched_quantity_base_units,
          received_quantity_base_units, shortage_quantity_base_units,
          unit_cost_milli_piasters, dispatched_cost_piasters, received_cost_piasters
        ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, 0)`,
      );
      for (const line of draftLines) {
        insertLineStmt.run(
          `stfl_${crypto.randomUUID()}`,
          transferId,
          line.itemId,
          line.qty,
          line.unitCostMilli,
          line.estimatedCostPiasters,
        );
      }

      const loaded = loadSqlTransferWithLines(ctx.db, transferId);
      if (loaded) {
        mirrorTransferToSettings(
          ctx.db,
          buildTransferRecordFromSql(loaded.header, loaded.lines),
          nowIso,
        );
      }

      return {
        transfer_id: transferId,
        transfer_number: transferNumber,
        status: 'draft',
        docstatus: 0,
        from_warehouse_id: fromWh.id,
        to_warehouse_id: toWh.id,
        total_units_dispatched: 0,
        movement_ids: [],
        dispatch_journal_entry_id: null,
        shortage_cost_center_id: resolvedShortageCcId,
      };
    }

    const dispatched = executeTransferDispatchCore({
      ctx,
      transferId,
      transferNumber,
      fromWh,
      toWh,
      items: input.items,
      notes: input.notes ?? null,
      shortageCostCenterId: input.shortage_cost_center_id ?? null,
      isExistingDraft: false,
      amendedFrom: null,
    });

    return {
      transfer_id: dispatched.transferId,
      transfer_number: dispatched.transferNumber,
      status: 'in_transit',
      docstatus: 1,
      from_warehouse_id: fromWh.id,
      to_warehouse_id: toWh.id,
      total_units_dispatched: dispatched.totalUnitsDispatched,
      movement_ids: dispatched.movementIds,
      dispatch_journal_entry_id: dispatched.dispatchJournalEntryId,
      shortage_cost_center_id: dispatched.shortageCostCenterId,
    };
  },
});

export const inventoryTransferSubmitAction = defineAction<
  TransferSubmitInput,
  TransferSubmitOutput
>({
  name: 'inventory.transfer.submit',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description:
    'Submits a draft stock transfer (docstatus 0 -> 1): deducts source warehouse stock and posts DR 1220 / CR 1210.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_transfer',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.transfer.submit');
    return {
      transfer_id: requireString(obj, 'transfer_id', 'inventory.transfer.submit'),
      shortage_cost_center_id: optionalString(obj, 'shortage_cost_center_id'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(input) {
    return input.transfer_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const loaded = loadSqlTransferWithLines(ctx.db, input.transfer_id);
    if (!loaded) {
      throw new Error(`TRANSFER_NOT_FOUND: '${input.transfer_id}'`);
    }
    if (loaded.header.docstatus !== 0 || loaded.header.status !== 'draft') {
      throw new Error(
        `TRANSFER_NOT_DRAFT: transfer '${loaded.header.id}' has docstatus=${String(loaded.header.docstatus)}, status='${loaded.header.status}'`,
      );
    }
    if (loaded.lines.length === 0) {
      throw new Error(`TRANSFER_HAS_NO_LINES: '${loaded.header.id}'`);
    }

    const fromWh = getWarehouseOrThrow(ctx.db, loaded.header.from_warehouse_id);
    const toWh = getWarehouseOrThrow(ctx.db, loaded.header.to_warehouse_id);

    const dispatched = executeTransferDispatchCore({
      ctx,
      transferId: loaded.header.id,
      transferNumber: loaded.header.transfer_number,
      fromWh,
      toWh,
      items: loaded.lines.map((l) => ({
        item_id: l.item_id,
        quantity_base_units: Number(l.dispatched_quantity_base_units),
      })),
      notes: input.notes ?? loaded.header.notes,
      shortageCostCenterId: input.shortage_cost_center_id ?? loaded.header.shortage_cost_center_id,
      isExistingDraft: true,
      amendedFrom: loaded.header.amended_from,
    });

    return {
      transfer_id: dispatched.transferId,
      transfer_number: dispatched.transferNumber,
      status: 'in_transit',
      docstatus: 1,
      from_warehouse_id: fromWh.id,
      to_warehouse_id: toWh.id,
      total_units_dispatched: dispatched.totalUnitsDispatched,
      movement_ids: dispatched.movementIds,
      dispatch_journal_entry_id: dispatched.dispatchJournalEntryId,
      shortage_cost_center_id: dispatched.shortageCostCenterId,
    };
  },
});

export const inventoryTransferConfirmReceiveAction = defineAction<
  TransferConfirmReceiveInput,
  TransferConfirmReceiveOutput
>({
  name: 'inventory.transfer.confirmReceive',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description:
    'Step 2 of 2-step stock transfer: confirms physical receipt into destination warehouse, updates destination moving average, and clears 1220 stock_in_transit.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_transfer',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.transfer.confirmReceive');
    let receivedItems: Array<{ item_id: string; received_quantity_base_units: number }> | undefined;
    if (obj['received_items'] !== undefined && obj['received_items'] !== null) {
      const parsedArr = parseArrayInput(
        obj['received_items'],
        'received_items',
        'inventory.transfer.confirmReceive',
      );
      receivedItems = parsedArr.map((entry, idx) => {
        const rec = asRecord(entry, `received_items[${idx}]`);
        const qty = requireInt(rec, 'received_quantity_base_units', `received_items[${idx}]`);
        if (qty < 0) {
          throw new Error(`received_items[${idx}].received_quantity_base_units must be >= 0`);
        }
        return {
          item_id: requireString(rec, 'item_id', `received_items[${idx}]`),
          received_quantity_base_units: qty,
        };
      });
    }

    return {
      transfer_id: requireString(obj, 'transfer_id', 'inventory.transfer.confirmReceive'),
      received_items: receivedItems,
      notes: optionalString(obj, 'notes'),
      shortage_cost_center_id: optionalString(obj, 'shortage_cost_center_id'),
    };
  },
  getEntityId(input) {
    return input.transfer_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const loaded = loadSqlTransferWithLines(ctx.db, input.transfer_id);
    if (!loaded) {
      throw new Error(`TRANSFER_NOT_FOUND: '${input.transfer_id}'`);
    }

    const { header, lines } = loaded;
    if (header.status !== 'in_transit' || header.docstatus !== 1) {
      throw new Error(
        `TRANSFER_ALREADY_FINALIZED: '${header.id}' has docstatus=${String(header.docstatus)}, status='${header.status}'`,
      );
    }

    const transferItemIds = new Set(lines.map((line) => line.item_id));
    const receivedMap = new Map<string, number>();
    if (input.received_items) {
      for (const entry of input.received_items) {
        if (!transferItemIds.has(entry.item_id)) {
          throw new Error(
            `UNKNOWN_TRANSFER_ITEM: item '${entry.item_id}' is not in transfer '${header.id}'`,
          );
        }
        if (receivedMap.has(entry.item_id)) {
          throw new Error(
            `DUPLICATE_TRANSFER_ITEM: duplicate item_id '${entry.item_id}' in received_items`,
          );
        }
        receivedMap.set(entry.item_id, entry.received_quantity_base_units);
      }
    }

    const nowIso = new Date().toISOString();
    const entryDate = nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, header.to_branch_id, entryDate);
    assertInventoryPeriodOpen(ctx.db, header.from_branch_id, entryDate);

    const destWh = getWarehouseOrThrow(ctx.db, header.to_warehouse_id);
    const shortageCostCenterId = input.shortage_cost_center_id
      ? validateInventoryCostCenterId(ctx.db, input.shortage_cost_center_id)
      : header.shortage_cost_center_id
        ? validateInventoryCostCenterId(ctx.db, header.shortage_cost_center_id)
        : resolveDefaultInventoryCostCenterId(ctx.db, destWh.branch_id);

    const movementIds: string[] = [];
    let totalReceived = 0;
    let totalShortage = 0;
    let totalDispatchedCostPiasters = 0;
    let totalReceivedCostPiasters = 0;
    const movementActorBy =
      ctx.actorType === 'user' ? (ctx.actorId ?? 'user_owner_default') : ctx.actorId;

    const updateLineStmt = ctx.db.prepare(
      `UPDATE stock_transfer_lines
       SET received_quantity_base_units = ?,
           shortage_quantity_base_units = ?,
           received_cost_piasters = ?
       WHERE id = ?`,
    );

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (!line) continue;

      const dispatchedQty = Number(line.dispatched_quantity_base_units);
      const unitCostMilli = Number(line.unit_cost_milli_piasters);
      const receivedQty = receivedMap.has(line.item_id)
        ? (receivedMap.get(line.item_id) ?? 0)
        : dispatchedQty;

      if (receivedQty > dispatchedQty) {
        throw new Error(
          `RECEIVED_EXCEEDS_DISPATCHED: item '${line.item_id}' received ${receivedQty} > dispatched ${dispatchedQty}`,
        );
      }

      const shortageQty = dispatchedQty - receivedQty;
      const dispatchedCostPiasters =
        Number(line.dispatched_cost_piasters) > 0 || unitCostMilli === 0
          ? Number(line.dispatched_cost_piasters)
          : Math.max(0, Math.round((unitCostMilli * dispatchedQty) / 1000));

      let receivedCostPiasters = 0;
      if (receivedQty === dispatchedQty) {
        receivedCostPiasters = dispatchedCostPiasters;
      } else if (receivedQty > 0) {
        receivedCostPiasters = Math.min(
          dispatchedCostPiasters,
          Math.max(0, Math.round((unitCostMilli * receivedQty) / 1000)),
        );
      }

      totalReceived += receivedQty;
      totalShortage += shortageQty;
      totalDispatchedCostPiasters += dispatchedCostPiasters;
      totalReceivedCostPiasters += receivedCostPiasters;

      if (receivedQty > 0) {
        const movId = `mov_${crypto.randomUUID()}`;
        const movIdemKey = ctx.dryRun
          ? `dry_${ctx.idempotencyKey}_in_${idx}`
          : `trf_in:${header.id}:${line.item_id}:${idx}`;

        ctx.db
          .prepare(
            `INSERT INTO stock_movements (
              id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
              unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
              cost_basis, reference_type, reference_id, void_of_movement_id,
              idempotency_key, actor_type, created_by, created_at
            ) VALUES (?, ?, ?, 'transfer_in', ?, ?, ?, 0, 'avg_cost', 'stock_transfer', ?, NULL, ?, ?, ?, ?)`,
          )
          .run(
            movId,
            header.to_warehouse_id,
            line.item_id,
            receivedQty,
            unitCostMilli,
            receivedCostPiasters,
            header.id,
            movIdemKey,
            ctx.actorType,
            movementActorBy,
            nowIso,
          );
        movementIds.push(movId);

        // Destination warehouse recalculates its own independent moving average
        rebuildItemCostProjection(ctx.db, line.item_id, header.to_warehouse_id);
      }

      updateLineStmt.run(receivedQty, shortageQty, receivedCostPiasters, line.id);
    }

    const shortageCostPiasters = Math.max(
      0,
      totalDispatchedCostPiasters - totalReceivedCostPiasters,
    );

    let receiveJournalEntryId: string | null = null;
    if (totalDispatchedCostPiasters > 0) {
      const recvJe = postBalancedInventoryJournalEntry(ctx.db, {
        branchId: destWh.branch_id,
        entryDate,
        description: `استلام تحويل مخزني ${header.transfer_number}`,
        referenceType: 'stock_transfer',
        referenceId: header.id,
        idempotencyKey: ctx.dryRun
          ? `dry_trf_recv_${ctx.idempotencyKey}`
          : `trf_recv_gl:${header.id}`,
        createdBy: ctx.actorId,
        lines: [
          {
            system_role: 'inventory_asset',
            debit_piasters: totalDispatchedCostPiasters,
            credit_piasters: 0,
            memo: `استلام مخزون تحويل ${header.transfer_number} (${destWh.name})`,
          },
          {
            system_role: 'stock_in_transit',
            debit_piasters: 0,
            credit_piasters: totalDispatchedCostPiasters,
            memo: `إقفال بضاعة بالطريق تحويل ${header.transfer_number}`,
          },
        ],
      });
      receiveJournalEntryId = recvJe.journal_entry_id;
    }

    let shortageJournalEntryId: string | null = null;
    if (shortageCostPiasters > 0) {
      const shortageJe = postBalancedInventoryJournalEntry(ctx.db, {
        branchId: destWh.branch_id,
        entryDate,
        description: `عجز نقل تحويل مخزني ${header.transfer_number}`,
        referenceType: 'stock_transfer',
        referenceId: header.id,
        idempotencyKey: ctx.dryRun
          ? `dry_trf_shortage_${ctx.idempotencyKey}`
          : `trf_shortage_gl:${header.id}`,
        createdBy: ctx.actorId,
        lines: [
          {
            system_role: 'inventory_waste_adjustment',
            cost_center_id: shortageCostCenterId,
            debit_piasters: shortageCostPiasters,
            credit_piasters: 0,
            memo: `عجز استلام تحويل مخزني ${header.transfer_number}`,
          },
          {
            system_role: 'inventory_asset',
            cost_center_id: shortageCostCenterId,
            debit_piasters: 0,
            credit_piasters: shortageCostPiasters,
            memo: `تخفيض أصل المخزون لعجز تحويل ${header.transfer_number}`,
          },
        ],
      });
      shortageJournalEntryId = shortageJe.journal_entry_id;
    }

    const finalStatus: 'received' | 'received_with_variance' =
      totalShortage > 0 ? 'received_with_variance' : 'received';

    ctx.db
      .prepare(
        `UPDATE stock_transfers
         SET status = ?,
             received_by = ?,
             received_at = ?,
             receive_notes = ?,
             shortage_cost_center_id = ?,
             receive_journal_entry_id = ?,
             shortage_journal_entry_id = ?
         WHERE id = ?`,
      )
      .run(
        finalStatus,
        ctx.actorId,
        nowIso,
        input.notes ?? null,
        shortageCostCenterId,
        receiveJournalEntryId,
        shortageJournalEntryId,
        header.id,
      );

    const updatedLoaded = loadSqlTransferWithLines(ctx.db, header.id);
    if (updatedLoaded) {
      mirrorTransferToSettings(
        ctx.db,
        buildTransferRecordFromSql(updatedLoaded.header, updatedLoaded.lines),
        nowIso,
      );
    }

    return {
      transfer_id: header.id,
      status: finalStatus,
      to_warehouse_id: header.to_warehouse_id,
      total_units_received: totalReceived,
      total_shortage_units: totalShortage,
      movement_ids: movementIds,
      receive_journal_entry_id: receiveJournalEntryId,
      shortage_journal_entry_id: shortageJournalEntryId,
      shortage_cost_piasters: shortageCostPiasters,
      shortage_cost_center_id: shortageCostCenterId,
    };
  },
});

export const inventoryTransferCancelAction = defineAction<
  TransferCancelInput,
  TransferCancelOutput
>({
  name: 'inventory.transfer.cancel',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description:
    'Cancels an in-transit stock transfer (docstatus 1 -> 2), returning stock to source warehouse via void_of_movement_id and reversing 1220/1210 GL.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_transfer',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.transfer.cancel');
    return {
      transfer_id: requireString(obj, 'transfer_id', 'inventory.transfer.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'inventory.transfer.cancel'),
    };
  },
  getEntityId(input) {
    return input.transfer_id;
  },
  handler(ctx, input) {
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'inventory.transfer.cancel');
    ensureV26Schema(ctx.db);

    const loaded = loadSqlTransferWithLines(ctx.db, input.transfer_id);
    if (!loaded) {
      throw new Error(`TRANSFER_NOT_FOUND: '${input.transfer_id}'`);
    }
    const { header } = loaded;
    if (header.docstatus !== 1 || header.status !== 'in_transit') {
      throw new Error(
        `TRANSFER_CANNOT_CANCEL: transfer '${header.id}' must be in_transit (docstatus=1), got docstatus=${String(header.docstatus)}, status='${header.status}'`,
      );
    }

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.slice(0, 10);
    const dispatchedDate = (header.dispatched_at ?? header.created_at).slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, header.from_branch_id, dispatchedDate);
    assertInventoryPeriodOpen(ctx.db, header.from_branch_id, todayDate);
    assertInventoryPeriodOpen(ctx.db, header.to_branch_id, todayDate);

    const origMovements = ctx.db
      .prepare(
        `SELECT id, warehouse_id, item_id, quantity_delta_base_units,
                unit_cost_milli_piasters, cost_piasters_total
         FROM stock_movements
         WHERE reference_type = 'stock_transfer'
           AND reference_id = ?
           AND movement_type = 'transfer_out'
           AND void_of_movement_id IS NULL
         ORDER BY rowid ASC`,
      )
      .all(header.id) as unknown as Array<{
      id: string;
      warehouse_id: string;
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
        ? `dry_${ctx.idempotencyKey}_cancel_${i}`
        : `trf_cancel:${header.id}:${mv.id}:${i}`;

      ctx.db
        .prepare(
          `INSERT INTO stock_movements (
            id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
            unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
            cost_basis, reference_type, reference_id, void_of_movement_id,
            idempotency_key, actor_type, created_by, created_at
          ) VALUES (?, ?, ?, 'transfer_in', ?, ?, ?, 0, 'avg_cost', 'stock_transfer_cancel', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          revId,
          mv.warehouse_id,
          mv.item_id,
          -Number(mv.quantity_delta_base_units),
          Number(mv.unit_cost_milli_piasters),
          Number(mv.cost_piasters_total),
          header.id,
          mv.id,
          revIdemKey,
          ctx.actorType,
          movementActorBy,
          nowIso,
        );
      reversedMovementIds.push(revId);
      rebuildItemCostProjection(ctx.db, mv.item_id, header.from_warehouse_id);
    }

    let cancelJournalEntryId: string | null = null;
    if (header.dispatch_journal_entry_id) {
      const revJe = postInventoryJournalReversal(ctx.db, {
        originalJournalEntryId: header.dispatch_journal_entry_id,
        branchId: header.from_branch_id,
        entryDate: todayDate,
        description: `إلغاء تحويل مخزني ${header.transfer_number} (${input.cancel_reason})`,
        referenceType: 'stock_transfer_cancel',
        referenceId: header.id,
        idempotencyKey: ctx.dryRun
          ? `dry_trf_cancel_gl_${ctx.idempotencyKey}`
          : `trf_cancel_gl:${header.id}`,
        createdBy: ctx.actorId,
      });
      cancelJournalEntryId = revJe.journal_entry_id;
    }

    ctx.db
      .prepare(
        `UPDATE stock_transfers
         SET docstatus = 2,
             status = 'cancelled',
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?,
             cancel_journal_entry_id = ?
         WHERE id = ?`,
      )
      .run(input.cancel_reason, ctx.actorId, nowIso, cancelJournalEntryId, header.id);

    const updatedLoaded = loadSqlTransferWithLines(ctx.db, header.id);
    if (updatedLoaded) {
      mirrorTransferToSettings(
        ctx.db,
        buildTransferRecordFromSql(updatedLoaded.header, updatedLoaded.lines),
        nowIso,
      );
    }

    return {
      transfer_id: header.id,
      status: 'cancelled',
      docstatus: 2,
      reversed_movement_ids: reversedMovementIds,
      cancel_journal_entry_id: cancelJournalEntryId,
      cancel_reason: input.cancel_reason,
    };
  },
});

export const inventoryTransferAmendAction = defineAction<
  TransferAmendInput,
  TransferAmendOutput
>({
  name: 'inventory.transfer.amend',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description:
    'Creates a new draft stock transfer (docstatus=0) referencing a cancelled transfer (docstatus=2) via amended_from.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'stock_transfer',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.transfer.amend');
    let items: Array<{ item_id: string; quantity_base_units: number }> | undefined;
    if (obj['items'] !== undefined && obj['items'] !== null) {
      const rawItems = parseArrayInput(obj['items'], 'items', 'inventory.transfer.amend');
      if (rawItems.length === 0) {
        throw new Error('inventory.transfer.amend.items must not be empty when provided');
      }
      items = rawItems.map((entry, idx) => {
        const rec = asRecord(entry, `items[${idx}]`);
        const qty = requireInt(rec, 'quantity_base_units', `items[${idx}]`);
        if (qty <= 0) {
          throw new Error(`items[${idx}].quantity_base_units must be > 0`);
        }
        return {
          item_id: requireString(rec, 'item_id', `items[${idx}]`),
          quantity_base_units: qty,
        };
      });
    }

    return {
      transfer_id: requireString(obj, 'transfer_id', 'inventory.transfer.amend'),
      items,
      notes: optionalString(obj, 'notes'),
      shortage_cost_center_id: optionalString(obj, 'shortage_cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.transfer_id;
  },
  handler(ctx, input) {
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.amend', 'inventory.transfer.amend');
    ensureV26Schema(ctx.db);

    const origLoaded = loadSqlTransferWithLines(ctx.db, input.transfer_id);
    if (!origLoaded) {
      throw new Error(`TRANSFER_NOT_FOUND: '${input.transfer_id}'`);
    }
    const { header: orig, lines: origLines } = origLoaded;
    if (orig.docstatus !== 2) {
      throw new Error(
        `AMEND_REQUIRES_CANCELLED_DOCUMENT: transfer '${orig.id}' must be cancelled (docstatus=2) before amending`,
      );
    }

    const fromWh = getWarehouseOrThrow(ctx.db, orig.from_warehouse_id);
    const toWh = getWarehouseOrThrow(ctx.db, orig.to_warehouse_id);
    const resolvedShortageCcId = input.shortage_cost_center_id
      ? validateInventoryCostCenterId(ctx.db, input.shortage_cost_center_id)
      : (orig.shortage_cost_center_id ?? resolveDefaultInventoryCostCenterId(ctx.db, toWh.branch_id));

    const sourceItems =
      input.items ??
      origLines.map((l) => ({
        item_id: l.item_id,
        quantity_base_units: Number(l.dispatched_quantity_base_units),
      }));

    const seenItems = new Set<string>();
    const amendedLines: Array<{
      itemId: string;
      qty: number;
      unitCostMilli: number;
      estimatedCostPiasters: number;
    }> = [];

    for (const lineInput of sourceItems) {
      if (seenItems.has(lineInput.item_id)) {
        throw new Error(
          `DUPLICATE_TRANSFER_ITEM: duplicate item_id '${lineInput.item_id}' in amended transfer`,
        );
      }
      seenItems.add(lineInput.item_id);

      const item = ctx.db
        .prepare('SELECT id FROM items WHERE id = ? AND is_active = 1')
        .get(lineInput.item_id) as unknown as { id: string } | undefined;
      if (!item) {
        throw new Error(`ITEM_NOT_FOUND_OR_INACTIVE: '${lineInput.item_id}'`);
      }

      const sourceCost = getWarehouseItemCost(ctx.db, fromWh.id, item.id);
      const unitCostMilli = Math.max(0, sourceCost.avgCostMilliPiasters);
      const estimatedCost = Math.max(
        0,
        Math.round((unitCostMilli * lineInput.quantity_base_units) / 1000),
      );
      amendedLines.push({
        itemId: item.id,
        qty: lineInput.quantity_base_units,
        unitCostMilli,
        estimatedCostPiasters: estimatedCost,
      });
    }

    const newTransferId = `trf_${crypto.randomUUID()}`;
    const newTransferNumber = generateAmendedTransferNumber(
      ctx.db,
      orig.transfer_number,
      orig.amended_from !== null,
    );
    const nowIso = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO stock_transfers (
          id, transfer_number, from_warehouse_id, from_branch_id, to_warehouse_id, to_branch_id,
          status, docstatus, amended_from, shortage_cost_center_id, notes, receive_notes,
          cancel_reason, dispatched_by, dispatched_at, received_by, received_at,
          cancelled_by, cancelled_at, dispatch_journal_entry_id, receive_journal_entry_id,
          shortage_journal_entry_id, cancel_journal_entry_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'draft', 0, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)`,
      )
      .run(
        newTransferId,
        newTransferNumber,
        fromWh.id,
        fromWh.branch_id,
        toWh.id,
        toWh.branch_id,
        orig.id,
        resolvedShortageCcId,
        input.notes ?? orig.notes,
        ctx.dryRun ? `dry_trf_amend:${ctx.idempotencyKey}` : `trf_amend:${ctx.idempotencyKey}`,
        ctx.actorId,
        nowIso,
      );

    const insertLineStmt = ctx.db.prepare(
      `INSERT INTO stock_transfer_lines (
        id, transfer_id, item_id, dispatched_quantity_base_units,
        received_quantity_base_units, shortage_quantity_base_units,
        unit_cost_milli_piasters, dispatched_cost_piasters, received_cost_piasters
      ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, 0)`,
    );
    for (const line of amendedLines) {
      insertLineStmt.run(
        `stfl_${crypto.randomUUID()}`,
        newTransferId,
        line.itemId,
        line.qty,
        line.unitCostMilli,
        line.estimatedCostPiasters,
      );
    }

    const newLoaded = loadSqlTransferWithLines(ctx.db, newTransferId);
    if (newLoaded) {
      mirrorTransferToSettings(
        ctx.db,
        buildTransferRecordFromSql(newLoaded.header, newLoaded.lines),
        nowIso,
      );
    }

    return {
      transfer_id: newTransferId,
      transfer_number: newTransferNumber,
      amended_from: orig.id,
      status: 'draft',
      docstatus: 0,
      from_warehouse_id: fromWh.id,
      to_warehouse_id: toWh.id,
      line_count: amendedLines.length,
      shortage_cost_center_id: resolvedShortageCcId,
    };
  },
});

export const inventoryStockBranchMatrixAction = defineAction<
  BranchMatrixInput,
  BranchMatrixOutput
>({
  name: 'inventory.stock.branchMatrix',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  description:
    'Returns real-time multi-branch & multi-warehouse stock visibility per SKU/barcode including in-transit quantities, per-warehouse costs, and low-stock alerts.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'stock_balances',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'inventory.stock.branchMatrix');
    return {
      branch_id: optionalString(obj, 'branch_id'),
      warehouse_id: optionalString(obj, 'warehouse_id'),
      search: optionalString(obj, 'search'),
      category_id: optionalString(obj, 'category_id'),
      low_stock_only: optionalBool(obj, 'low_stock_only'),
    };
  },
  handler(ctx, input) {
    const whClauses: string[] = ['w.is_active = 1'];
    const whParams: string[] = [];
    if (input.branch_id) {
      whClauses.push('w.branch_id = ?');
      whParams.push(input.branch_id);
    }
    if (input.warehouse_id) {
      whClauses.push('w.id = ?');
      whParams.push(input.warehouse_id);
    }
    const warehousesRaw = ctx.db
      .prepare(
        `SELECT w.id, w.branch_id, w.name, b.name AS branch_name,
                w.is_default_prep_warehouse, w.is_active
         FROM warehouses w
         JOIN branches b ON b.id = w.branch_id
         WHERE ${whClauses.join(' AND ')}
         ORDER BY b.name ASC, w.name ASC`,
      )
      .all(...whParams) as unknown as WarehouseRow[];

    const warehouses: WarehouseDescriptor[] = warehousesRaw.map((w) => ({
      warehouse_id: w.id,
      warehouse_name: w.name,
      branch_id: w.branch_id,
      branch_name: w.branch_name,
      is_default_prep_warehouse: w.is_default_prep_warehouse === 1,
    }));
    const visibleWarehouseIds = new Set(warehouses.map((w) => w.warehouse_id));

    const itemsRaw = ctx.db
      .prepare(
        `SELECT id, sku, barcode, name, category_id, base_unit,
                sale_price_piasters, avg_cost_milli_piasters, reorder_level_base_units
         FROM items
         WHERE is_active = 1
         ORDER BY name ASC, sku ASC`,
      )
      .all() as unknown as ItemRow[];

    const balanceRows = ctx.db
      .prepare(
        `SELECT warehouse_id, item_id,
                COALESCE(SUM(quantity_delta_base_units), 0) AS qty
         FROM stock_movements
         GROUP BY warehouse_id, item_id`,
      )
      .all() as unknown as Array<{
      warehouse_id: string;
      item_id: string;
      qty: number;
    }>;

    const onHandByKey = new Map<string, number>();
    for (const row of balanceRows) {
      const key = `${row.warehouse_id}::${row.item_id}`;
      onHandByKey.set(key, Number(row.qty));
    }

    const whAvgCostByKey = new Map<string, number>();
    if (isV26SchemaApplied(ctx.db)) {
      const costRows = ctx.db
        .prepare('SELECT warehouse_id, item_id, avg_cost_milli_piasters FROM warehouse_item_costs')
        .all() as unknown as Array<{
        warehouse_id: string;
        item_id: string;
        avg_cost_milli_piasters: number;
      }>;
      for (const row of costRows) {
        whAvgCostByKey.set(`${row.warehouse_id}::${row.item_id}`, Number(row.avg_cost_milli_piasters));
      }
    }

    const transfers = loadAllTransfers(ctx.db);
    const inTransitTransfers = transfers.filter((t) => {
      if (t.status !== 'in_transit') return false;
      if (t.docstatus !== undefined && t.docstatus !== 1) return false;
      if (!input.branch_id && !input.warehouse_id) return true;
      return (
        visibleWarehouseIds.has(t.to_warehouse_id) ||
        visibleWarehouseIds.has(t.from_warehouse_id)
      );
    });
    const inTransitByDestKey = new Map<string, number>();
    for (const trf of inTransitTransfers) {
      if (!visibleWarehouseIds.has(trf.to_warehouse_id)) {
        continue;
      }
      for (const line of trf.items) {
        const key = `${trf.to_warehouse_id}::${line.item_id}`;
        inTransitByDestKey.set(
          key,
          (inTransitByDestKey.get(key) ?? 0) + line.dispatched_quantity_base_units,
        );
      }
    }

    const canViewCost = canActorViewItemCost(
      ctx.db,
      ctx.actorType,
      ctx.actorId,
      ctx.subjectUserId,
    );
    const lowStockSummary = computeLowStockSummary(ctx.db, {
      branchId: input.branch_id,
      warehouseId: input.warehouse_id,
    });
    const lowAlertKeys = new Set<string>(
      lowStockSummary.alerts.map((a) => `${a.warehouse_id}::${a.item_id}`),
    );

    const searchNeedle = input.search?.toLowerCase();
    const matrixRows: BranchMatrixItemRow[] = [];
    let lowStockCount = 0;

    for (const item of itemsRaw) {
      if (input.category_id && item.category_id !== input.category_id) {
        continue;
      }
      if (searchNeedle) {
        const matchesName = item.name.toLowerCase().includes(searchNeedle);
        const matchesSku = item.sku.toLowerCase().includes(searchNeedle);
        const matchesBarcode = (item.barcode ?? '').toLowerCase().includes(searchNeedle);
        if (!matchesName && !matchesSku && !matchesBarcode) {
          continue;
        }
      }

      let totalOnHand = 0;
      let totalInTransit = 0;
      const lowStockWarehouseIds: string[] = [];

      const byWarehouse: ItemWarehouseStockCell[] = warehouses.map((wh) => {
        const key = `${wh.warehouse_id}::${item.id}`;
        const onHand = onHandByKey.get(key) ?? 0;
        const inTransitIn = inTransitByDestKey.get(key) ?? 0;
        totalOnHand += onHand;
        totalInTransit += inTransitIn;
        const cellLow = lowAlertKeys.has(key);
        if (cellLow) {
          lowStockWarehouseIds.push(wh.warehouse_id);
        }
        const whAvgCost = whAvgCostByKey.has(key)
          ? (whAvgCostByKey.get(key) ?? 0)
          : item.avg_cost_milli_piasters;
        return {
          warehouse_id: wh.warehouse_id,
          warehouse_name: wh.warehouse_name,
          branch_id: wh.branch_id,
          branch_name: wh.branch_name,
          on_hand_base_units: onHand,
          in_transit_in_base_units: inTransitIn,
          is_low_stock: cellLow,
          avg_cost_milli_piasters: canViewCost ? whAvgCost : null,
        };
      });

      const itemLow = lowStockWarehouseIds.length > 0;
      if (itemLow) {
        lowStockCount += 1;
      }

      if (input.low_stock_only && !itemLow) {
        continue;
      }

      matrixRows.push({
        item_id: item.id,
        sku: item.sku,
        barcode: item.barcode,
        name: item.name,
        category_id: item.category_id,
        base_unit: item.base_unit,
        sale_price_piasters: item.sale_price_piasters,
        avg_cost_milli_piasters: canViewCost ? item.avg_cost_milli_piasters : null,
        reorder_level_base_units: item.reorder_level_base_units,
        total_on_hand_base_units: totalOnHand,
        total_in_transit_base_units: totalInTransit,
        is_low_stock: itemLow,
        low_stock_warehouse_ids: lowStockWarehouseIds,
        by_warehouse: byWarehouse,
      });
    }

    return {
      warehouses,
      items: matrixRows,
      low_stock_item_count: lowStockCount,
      in_transit_transfers_count: inTransitTransfers.length,
    };
  },
});

export interface TransferListInput {
  branch_id?: string;
  limit: number;
}

export interface TransferListOutput {
  transfers: StockTransferRecord[];
}

export const inventoryTransferListAction = defineAction<TransferListInput, TransferListOutput>({
  name: 'inventory.transfer.list',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  description:
    'Lists inter-branch/inter-warehouse stock transfers optionally scoped to a branch.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'stock_transfer',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'inventory.transfer.list');
    const rawLimit = typeof obj['limit'] === 'number' ? Math.trunc(obj['limit']) : 100;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      limit: Math.max(1, Math.min(500, Number.isFinite(rawLimit) ? rawLimit : 100)),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'transfers_list',
  handler(ctx, input) {
    if (isV26SchemaApplied(ctx.db)) {
      const sqlTransfers = loadAllTransfers(ctx.db);
      const filtered: StockTransferRecord[] = [];
      for (const trf of sqlTransfers) {
        if (
          input.branch_id &&
          trf.from_branch_id !== input.branch_id &&
          trf.to_branch_id !== input.branch_id
        ) {
          continue;
        }
        filtered.push(trf);
        if (filtered.length >= input.limit) {
          break;
        }
      }
      return { transfers: filtered };
    }

    const rows = ctx.db
      .prepare(
        "SELECT branch_id, value_json FROM settings WHERE key LIKE 'stock_transfer:%' ORDER BY updated_at DESC",
      )
      .all() as unknown as Array<{ branch_id: string; value_json: string }>;

    const transfers: StockTransferRecord[] = [];
    for (const row of rows) {
      const parsed = JSON.parse(row.value_json) as StockTransferRecord;
      if (
        input.branch_id &&
        parsed.from_branch_id !== input.branch_id &&
        parsed.to_branch_id !== input.branch_id &&
        row.branch_id !== input.branch_id
      ) {
        continue;
      }
      transfers.push(parsed);
      if (transfers.length >= input.limit) {
        break;
      }
    }

    return { transfers };
  },
});
