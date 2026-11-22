import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defineAction } from '@nexcore/core';
import { postBalancedInventoryJournalEntry } from './gl-helper.js';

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
  avg_cost_milli_piasters: number;
  reorder_level_base_units: number;
}

export interface TransferLineRecord {
  item_id: string;
  dispatched_quantity_base_units: number;
  received_quantity_base_units: number;
  shortage_quantity_base_units: number;
  unit_cost_milli_piasters: number;
}

export interface StockTransferRecord {
  transfer_id: string;
  from_warehouse_id: string;
  from_branch_id: string;
  to_warehouse_id: string;
  to_branch_id: string;
  status: 'in_transit' | 'received' | 'received_with_variance';
  items: TransferLineRecord[];
  notes: string | null;
  receive_notes: string | null;
  dispatched_by: string | null;
  dispatched_at: string;
  received_by: string | null;
  received_at: string | null;
  shortage_journal_entry_id?: string | null;
}

export interface TransferDispatchInput {
  transfer_id?: string;
  from_warehouse_id: string;
  to_warehouse_id: string;
  items: Array<{ item_id: string; quantity_base_units: number }>;
  notes?: string;
}

export interface TransferDispatchOutput {
  transfer_id: string;
  status: 'in_transit';
  from_warehouse_id: string;
  to_warehouse_id: string;
  total_units_dispatched: number;
  movement_ids: string[];
}

export interface TransferConfirmReceiveInput {
  transfer_id: string;
  received_items?: Array<{ item_id: string; received_quantity_base_units: number }>;
  notes?: string;
}

export interface TransferConfirmReceiveOutput {
  transfer_id: string;
  status: 'received' | 'received_with_variance';
  to_warehouse_id: string;
  total_units_received: number;
  total_shortage_units: number;
  movement_ids: string[];
  shortage_journal_entry_id: string | null;
}

export interface BranchMatrixInput {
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
}

export interface BranchMatrixItemRow {
  item_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string;
  base_unit: string;
  sale_price_piasters: number;
  avg_cost_milli_piasters: number;
  reorder_level_base_units: number;
  total_on_hand_base_units: number;
  total_in_transit_base_units: number;
  is_low_stock: boolean;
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

function loadAllTransfers(db: DatabaseSync): StockTransferRecord[] {
  const rows = db
    .prepare("SELECT value_json FROM settings WHERE key LIKE 'stock_transfer:%'")
    .all() as unknown as Array<{ value_json: string }>;

  return rows.map((r) => JSON.parse(r.value_json) as StockTransferRecord);
}

export const inventoryTransferDispatchAction = defineAction<
  TransferDispatchInput,
  TransferDispatchOutput
>({
  name: 'inventory.transfer.dispatch',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description:
    'Step 1 of 2-step inter-branch stock transfer: deducts transfer_out from source warehouse and marks shipment in_transit.',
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
    };
  },
  getEntityId(_input, output) {
    return output.transfer_id;
  },
  handler(ctx, input) {
    if (input.from_warehouse_id === input.to_warehouse_id) {
      throw new Error('TRANSFER_SAME_WAREHOUSE: source and destination warehouses must differ');
    }

    const fromWh = getWarehouseOrThrow(ctx.db, input.from_warehouse_id);
    const toWh = getWarehouseOrThrow(ctx.db, input.to_warehouse_id);

    const transferId = input.transfer_id ?? `trf_${crypto.randomUUID()}`;
    const existing = ctx.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(`stock_transfer:${transferId}`) as unknown as { value_json: string } | undefined;
    if (existing) {
      throw new Error(`TRANSFER_ALREADY_EXISTS: '${transferId}'`);
    }

    const nowIso = new Date().toISOString();
    const movementIds: string[] = [];
    const lines: TransferLineRecord[] = [];
    const seenDispatchItems = new Set<string>();
    let totalDispatched = 0;

    for (let i = 0; i < input.items.length; i += 1) {
      const lineInput = input.items[i];
      if (!lineInput) continue;

      if (seenDispatchItems.has(lineInput.item_id)) {
        throw new Error(
          `DUPLICATE_TRANSFER_ITEM: duplicate item_id '${lineInput.item_id}' in transfer dispatch`,
        );
      }
      seenDispatchItems.add(lineInput.item_id);

      const item = ctx.db
        .prepare('SELECT id, avg_cost_milli_piasters FROM items WHERE id = ? AND is_active = 1')
        .get(lineInput.item_id) as unknown as
        | { id: string; avg_cost_milli_piasters: number }
        | undefined;
      if (!item) {
        throw new Error(`ITEM_NOT_FOUND_OR_INACTIVE: '${lineInput.item_id}'`);
      }

      const currentOnHand = getWarehouseItemOnHand(ctx.db, fromWh.id, item.id);
      if (currentOnHand < lineInput.quantity_base_units) {
        throw new Error(
          `INSUFFICIENT_STOCK_FOR_TRANSFER: item '${item.id}' has ${currentOnHand} in '${fromWh.id}', requested ${lineInput.quantity_base_units}`,
        );
      }

      const movId = `mov_${crypto.randomUUID()}`;
      const costPiasters = Math.max(
        0,
        Math.round((item.avg_cost_milli_piasters * lineInput.quantity_base_units) / 1000),
      );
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
          item.avg_cost_milli_piasters,
          costPiasters,
          transferId,
          movIdemKey,
          ctx.actorType,
          ctx.actorId,
          nowIso,
        );

      movementIds.push(movId);
      totalDispatched += lineInput.quantity_base_units;
      lines.push({
        item_id: item.id,
        dispatched_quantity_base_units: lineInput.quantity_base_units,
        received_quantity_base_units: 0,
        shortage_quantity_base_units: 0,
        unit_cost_milli_piasters: item.avg_cost_milli_piasters,
      });
    }

    const record: StockTransferRecord = {
      transfer_id: transferId,
      from_warehouse_id: fromWh.id,
      from_branch_id: fromWh.branch_id,
      to_warehouse_id: toWh.id,
      to_branch_id: toWh.branch_id,
      status: 'in_transit',
      items: lines,
      notes: input.notes ?? null,
      receive_notes: null,
      dispatched_by: ctx.actorId,
      dispatched_at: nowIso,
      received_by: null,
      received_at: null,
    };

    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(`stock_transfer:${transferId}`, fromWh.branch_id, JSON.stringify(record), nowIso);

    return {
      transfer_id: transferId,
      status: 'in_transit',
      from_warehouse_id: fromWh.id,
      to_warehouse_id: toWh.id,
      total_units_dispatched: totalDispatched,
      movement_ids: movementIds,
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
    'Step 2 of 2-step inter-branch stock transfer: confirms physical receipt into destination warehouse and records any transit variance.',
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
    };
  },
  getEntityId(input) {
    return input.transfer_id;
  },
  handler(ctx, input) {
    const settingRow = ctx.db
      .prepare('SELECT branch_id, value_json FROM settings WHERE key = ?')
      .get(`stock_transfer:${input.transfer_id}`) as unknown as
      | { branch_id: string; value_json: string }
      | undefined;

    if (!settingRow) {
      throw new Error(`TRANSFER_NOT_FOUND: '${input.transfer_id}'`);
    }

    const transfer = JSON.parse(settingRow.value_json) as StockTransferRecord;
    if (transfer.status !== 'in_transit') {
      throw new Error(
        `TRANSFER_ALREADY_FINALIZED: '${transfer.transfer_id}' already has status '${transfer.status}'`,
      );
    }

    const transferItemIds = new Set(transfer.items.map((line) => line.item_id));
    const receivedMap = new Map<string, number>();
    if (input.received_items) {
      for (const entry of input.received_items) {
        if (!transferItemIds.has(entry.item_id)) {
          throw new Error(
            `UNKNOWN_TRANSFER_ITEM: item '${entry.item_id}' is not in transfer '${transfer.transfer_id}'`,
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
    const movementIds: string[] = [];
    let totalReceived = 0;
    let totalShortage = 0;
    let totalShortageCostMilli = 0;

    const updatedItems: TransferLineRecord[] = transfer.items.map((line, idx) => {
      const receivedQty = receivedMap.has(line.item_id)
        ? (receivedMap.get(line.item_id) ?? 0)
        : line.dispatched_quantity_base_units;

      if (receivedQty > line.dispatched_quantity_base_units) {
        throw new Error(
          `RECEIVED_EXCEEDS_DISPATCHED: item '${line.item_id}' received ${receivedQty} > dispatched ${line.dispatched_quantity_base_units}`,
        );
      }

      const shortageQty = line.dispatched_quantity_base_units - receivedQty;
      totalReceived += receivedQty;
      totalShortage += shortageQty;
      totalShortageCostMilli += shortageQty * line.unit_cost_milli_piasters;

      if (receivedQty > 0) {
        const movId = `mov_${crypto.randomUUID()}`;
        const costPiasters = Math.max(
          0,
          Math.round((line.unit_cost_milli_piasters * receivedQty) / 1000),
        );
        const movIdemKey = ctx.dryRun
          ? `dry_${ctx.idempotencyKey}_in_${idx}`
          : `trf_in:${transfer.transfer_id}:${line.item_id}:${idx}`;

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
            transfer.to_warehouse_id,
            line.item_id,
            receivedQty,
            line.unit_cost_milli_piasters,
            costPiasters,
            transfer.transfer_id,
            movIdemKey,
            ctx.actorType,
            ctx.actorId,
            nowIso,
          );
        movementIds.push(movId);
      }

      return {
        ...line,
        received_quantity_base_units: receivedQty,
        shortage_quantity_base_units: shortageQty,
      };
    });

    const shortageCostPiasters = Math.round(totalShortageCostMilli / 1000);
    let shortageJournalEntryId: string | null = null;
    if (shortageCostPiasters > 0) {
      const destWh = getWarehouseOrThrow(ctx.db, transfer.to_warehouse_id);
      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId: destWh.branch_id,
        entryDate: nowIso.slice(0, 10),
        description: `عجز تحويل مخزني ${transfer.transfer_id}`,
        referenceType: 'stock_transfer',
        referenceId: transfer.transfer_id,
        idempotencyKey: ctx.dryRun
          ? `dry_trf_shortage_${ctx.idempotencyKey}`
          : `trf_shortage_gl:${transfer.transfer_id}`,
        createdBy: ctx.actorId,
        lines: [
          {
            system_role: 'inventory_waste_adjustment',
            debit_piasters: shortageCostPiasters,
            credit_piasters: 0,
            memo: `عجز استلام تحويل ${transfer.transfer_id}`,
          },
          {
            system_role: 'inventory_asset',
            debit_piasters: 0,
            credit_piasters: shortageCostPiasters,
            memo: `تخفيض أصل المخزون لعجز تحويل ${transfer.transfer_id}`,
          },
        ],
      });
      shortageJournalEntryId = je.journal_entry_id;
    }

    const finalStatus: 'received' | 'received_with_variance' =
      totalShortage > 0 ? 'received_with_variance' : 'received';

    const updatedRecord: StockTransferRecord = {
      ...transfer,
      status: finalStatus,
      items: updatedItems,
      receive_notes: input.notes ?? null,
      received_by: ctx.actorId,
      received_at: nowIso,
      shortage_journal_entry_id: shortageJournalEntryId,
    };

    ctx.db
      .prepare('UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ? AND branch_id = ?')
      .run(
        JSON.stringify(updatedRecord),
        nowIso,
        `stock_transfer:${transfer.transfer_id}`,
        settingRow.branch_id,
      );

    return {
      transfer_id: transfer.transfer_id,
      status: finalStatus,
      to_warehouse_id: transfer.to_warehouse_id,
      total_units_received: totalReceived,
      total_shortage_units: totalShortage,
      movement_ids: movementIds,
      shortage_journal_entry_id: shortageJournalEntryId,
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
    'Returns real-time multi-branch & multi-warehouse stock visibility per SKU/barcode including in-transit quantities and low-stock alerts.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'stock_balances',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'inventory.stock.branchMatrix');
    return {
      search: optionalString(obj, 'search'),
      category_id: optionalString(obj, 'category_id'),
      low_stock_only: optionalBool(obj, 'low_stock_only'),
    };
  },
  handler(ctx, input) {
    const warehousesRaw = ctx.db
      .prepare(
        `SELECT w.id, w.branch_id, w.name, b.name AS branch_name,
                w.is_default_prep_warehouse, w.is_active
         FROM warehouses w
         JOIN branches b ON b.id = w.branch_id
         WHERE w.is_active = 1
         ORDER BY b.name ASC, w.name ASC`,
      )
      .all() as unknown as WarehouseRow[];

    const warehouses: WarehouseDescriptor[] = warehousesRaw.map((w) => ({
      warehouse_id: w.id,
      warehouse_name: w.name,
      branch_id: w.branch_id,
      branch_name: w.branch_name,
      is_default_prep_warehouse: w.is_default_prep_warehouse === 1,
    }));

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
        `SELECT warehouse_id, item_id, COALESCE(SUM(quantity_delta_base_units), 0) AS qty
         FROM stock_movements
         GROUP BY warehouse_id, item_id`,
      )
      .all() as unknown as Array<{ warehouse_id: string; item_id: string; qty: number }>;

    const onHandByKey = new Map<string, number>();
    for (const row of balanceRows) {
      onHandByKey.set(`${row.warehouse_id}::${row.item_id}`, Number(row.qty));
    }

    const transfers = loadAllTransfers(ctx.db);
    const inTransitTransfers = transfers.filter((t) => t.status === 'in_transit');
    const inTransitByDestKey = new Map<string, number>();
    for (const trf of inTransitTransfers) {
      for (const line of trf.items) {
        const key = `${trf.to_warehouse_id}::${line.item_id}`;
        inTransitByDestKey.set(
          key,
          (inTransitByDestKey.get(key) ?? 0) + line.dispatched_quantity_base_units,
        );
      }
    }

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
      let anyWarehouseLow = false;

      const byWarehouse: ItemWarehouseStockCell[] = warehouses.map((wh) => {
        const key = `${wh.warehouse_id}::${item.id}`;
        const onHand = onHandByKey.get(key) ?? 0;
        const inTransitIn = inTransitByDestKey.get(key) ?? 0;
        totalOnHand += onHand;
        totalInTransit += inTransitIn;
        const cellLow = item.reorder_level_base_units > 0 && onHand <= item.reorder_level_base_units;
        if (cellLow) {
          anyWarehouseLow = true;
        }
        return {
          warehouse_id: wh.warehouse_id,
          warehouse_name: wh.warehouse_name,
          branch_id: wh.branch_id,
          branch_name: wh.branch_name,
          on_hand_base_units: onHand,
          in_transit_in_base_units: inTransitIn,
          is_low_stock: cellLow,
        };
      });

      const itemLow =
        item.reorder_level_base_units > 0 &&
        (anyWarehouseLow || totalOnHand <= item.reorder_level_base_units);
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
        avg_cost_milli_piasters: item.avg_cost_milli_piasters,
        reorder_level_base_units: item.reorder_level_base_units,
        total_on_hand_base_units: totalOnHand,
        total_in_transit_base_units: totalInTransit,
        is_low_stock: itemLow,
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
