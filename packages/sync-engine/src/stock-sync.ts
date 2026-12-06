import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { enqueueSyncOutboxRecord } from './sync-engine.js';
import type {
  CaptureBranchSyncOptions,
  CaptureBranchSyncResult,
  StoredCloudSyncRecord,
} from './types.js';

export interface WarehouseSyncPayload {
  id: string;
  branch_id: string;
  branch_name: string;
  name: string;
  is_default_prep_warehouse: number;
  is_active: number;
}

export interface ItemCatalogSyncPayload {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string;
  base_unit: string;
  sale_price_piasters: number;
  avg_cost_milli_piasters: number;
  reorder_level_base_units: number;
  is_active: number;
}

export interface StockMovementSyncPayload {
  id: string;
  warehouse_id: string;
  branch_id: string;
  item_id: string;
  movement_type: string;
  quantity_delta_base_units: number;
  reference_type: string;
  reference_id: string;
  created_at: string;
}

export interface CloudBranchStockCell {
  warehouse_id: string;
  warehouse_name: string;
  branch_id: string;
  branch_name: string;
  on_hand_base_units: number;
  is_low_stock: boolean;
}

export interface CloudBranchStockItem {
  item_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  base_unit: string;
  sale_price_piasters: number;
  reorder_level_base_units: number;
  total_on_hand_base_units: number;
  is_low_stock: boolean;
  by_warehouse: CloudBranchStockCell[];
}

export interface CloudBranchStockMatrix {
  warehouses: Array<{
    warehouse_id: string;
    warehouse_name: string;
    branch_id: string;
    branch_name: string;
  }>;
  items: CloudBranchStockItem[];
  low_stock_item_count: number;
}

export interface StockParityMismatch {
  warehouse_id: string;
  item_id: string;
  local_qty: number;
  cloud_qty: number;
  diff: number;
}

export interface StockMatrixParityReport {
  ok: boolean;
  checked_cells: number;
  mismatches: StockParityMismatch[];
}

function digestSyncFields(fields: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);
}

function buildVersionedSyncKey(db: DatabaseSync, prefix: string, digest: string): string {
  const matchPrefix = `${prefix}:`;
  const rows = db
    .prepare(
      `SELECT idempotency_key
       FROM sync_outbox
       WHERE substr(idempotency_key, 1, ?) = ?
       ORDER BY rowid DESC`,
    )
    .all(matchPrefix.length, matchPrefix) as unknown as Array<{ idempotency_key: string }>;

  if (rows.length === 0) {
    return `${prefix}:${digest}:1`;
  }

  const latestKey = rows[0]?.idempotency_key ?? '';
  const parts = latestKey.split(':');
  const latestDigest = parts[parts.length - 2];
  if (latestDigest === digest) {
    return latestKey;
  }

  return `${prefix}:${digest}:${rows.length + 1}`;
}

/**
 * Captures branch warehouses, active catalog items, and append-only stock_movements into sync_outbox
 * for exact cross-branch piece visibility in the cloud Owner Dashboard (NexPulse).
 */
export function captureBranchStockToSyncOutbox(
  db: DatabaseSync,
  options: CaptureBranchSyncOptions,
): CaptureBranchSyncResult {
  const savepointName = `nexcore_stock_cap_${crypto.randomBytes(6).toString('hex')}`;
  const capturedAt = options.capturedAt ?? new Date().toISOString();

  let enqueued = 0;
  let alreadyPresent = 0;
  let totalScanned = 0;

  const track = (
    actionName: 'sync.warehouse.upsert' | 'sync.item.upsert' | 'sync.stock_movement.append',
    payload: unknown,
    idempotencyKey: string,
    createdAt: string,
  ): void => {
    totalScanned += 1;
    const res = enqueueSyncOutboxRecord(db, {
      deviceId: options.deviceId,
      actionName,
      payload,
      idempotencyKey,
      createdAt,
    });
    if (res.inserted) {
      enqueued += 1;
    } else {
      alreadyPresent += 1;
    }
  };

  db.exec(`SAVEPOINT ${savepointName}`);
  try {
    const warehouses = db
      .prepare(
        `SELECT w.id, w.branch_id, b.name AS branch_name, w.name,
                w.is_default_prep_warehouse, w.is_active, w.created_at
         FROM warehouses w
         JOIN branches b ON b.id = w.branch_id
         WHERE w.branch_id = ?
         ORDER BY w.created_at ASC, w.id ASC`,
      )
      .all(options.branchId) as unknown as Array<WarehouseSyncPayload & { created_at: string }>;

    for (const wh of warehouses) {
      const payload: WarehouseSyncPayload = {
        id: wh.id,
        branch_id: wh.branch_id,
        branch_name: wh.branch_name,
        name: wh.name,
        is_default_prep_warehouse: wh.is_default_prep_warehouse,
        is_active: wh.is_active,
      };
      const whDigest = digestSyncFields({
        name: wh.name,
        is_default_prep_warehouse: wh.is_default_prep_warehouse,
        is_active: wh.is_active,
      });
      track(
        'sync.warehouse.upsert',
        payload,
        buildVersionedSyncKey(db, `sync:warehouse:${wh.id}`, whDigest),
        wh.created_at ?? capturedAt,
      );
    }

    const items = db
      .prepare(
        `SELECT id, sku, barcode, name, category_id, base_unit, sale_price_piasters,
                avg_cost_milli_piasters, reorder_level_base_units, is_active, created_at
         FROM items
         ORDER BY created_at ASC, id ASC`,
      )
      .all() as unknown as Array<ItemCatalogSyncPayload & { created_at: string }>;

    for (const item of items) {
      const payload: ItemCatalogSyncPayload = {
        id: item.id,
        sku: item.sku,
        barcode: item.barcode,
        name: item.name,
        category_id: item.category_id,
        base_unit: item.base_unit,
        sale_price_piasters: item.sale_price_piasters,
        avg_cost_milli_piasters: item.avg_cost_milli_piasters,
        reorder_level_base_units: item.reorder_level_base_units,
        is_active: item.is_active,
      };
      const itemDigest = digestSyncFields({
        name: item.name,
        sku: item.sku,
        barcode: item.barcode,
        category_id: item.category_id,
        sale_price_piasters: item.sale_price_piasters,
        avg_cost_milli_piasters: item.avg_cost_milli_piasters,
        reorder_level_base_units: item.reorder_level_base_units,
        is_active: item.is_active,
      });
      track(
        'sync.item.upsert',
        payload,
        buildVersionedSyncKey(db, `sync:item:${item.id}`, itemDigest),
        item.created_at ?? capturedAt,
      );
    }

    const movements = db
      .prepare(
        `SELECT sm.id, sm.warehouse_id, w.branch_id, sm.item_id, sm.movement_type,
                sm.quantity_delta_base_units, sm.reference_type, sm.reference_id, sm.created_at
         FROM stock_movements sm
         JOIN warehouses w ON w.id = sm.warehouse_id
         WHERE w.branch_id = ?
         ORDER BY sm.created_at ASC, sm.id ASC`,
      )
      .all(options.branchId) as unknown as StockMovementSyncPayload[];

    for (const mv of movements) {
      track(
        'sync.stock_movement.append',
        mv,
        `sync:stock_movement:${mv.id}`,
        mv.created_at ?? capturedAt,
      );
    }

    db.exec(`RELEASE SAVEPOINT ${savepointName}`);
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
    db.exec(`RELEASE SAVEPOINT ${savepointName}`);
    throw err;
  }

  return {
    enqueued,
    already_present: alreadyPresent,
    total_scanned: totalScanned,
  };
}

/**
 * Pure read-only aggregation computing exact piece balances across every synced branch & warehouse.
 */
export function computeCloudBranchStockMatrix(
  cloudRecords: readonly StoredCloudSyncRecord[],
): CloudBranchStockMatrix {
  const sorted = [...cloudRecords].sort((a, b) => a.stored_seq - b.stored_seq);

  const warehousesById = new Map<string, WarehouseSyncPayload>();
  const itemsById = new Map<string, ItemCatalogSyncPayload>();
  const movementsById = new Map<string, StockMovementSyncPayload>();

  for (const rec of sorted) {
    if (rec.action_name === 'sync.warehouse.upsert') {
      const payload = JSON.parse(rec.payload_json) as WarehouseSyncPayload;
      warehousesById.set(payload.id, payload);
    } else if (rec.action_name === 'sync.item.upsert') {
      const payload = JSON.parse(rec.payload_json) as ItemCatalogSyncPayload;
      itemsById.set(payload.id, payload);
    } else if (rec.action_name === 'sync.stock_movement.append') {
      const payload = JSON.parse(rec.payload_json) as StockMovementSyncPayload;
      movementsById.set(payload.id, payload);
    }
  }

  const activeWarehouses = Array.from(warehousesById.values())
    .filter((w) => w.is_active === 1)
    .sort((a, b) => a.branch_name.localeCompare(b.branch_name) || a.name.localeCompare(b.name));

  const activeItems = Array.from(itemsById.values())
    .filter((i) => i.is_active === 1)
    .sort((a, b) => a.name.localeCompare(b.name) || a.sku.localeCompare(b.sku));

  const qtyByKey = new Map<string, number>();
  const hasHistoryByKey = new Set<string>();
  for (const mv of movementsById.values()) {
    const key = `${mv.warehouse_id}::${mv.item_id}`;
    qtyByKey.set(key, (qtyByKey.get(key) ?? 0) + mv.quantity_delta_base_units);
    hasHistoryByKey.add(key);
  }

  let lowStockItemCount = 0;
  const items: CloudBranchStockItem[] = activeItems.map((item) => {
    let totalOnHand = 0;
    let anyLow = false;

    const byWarehouse: CloudBranchStockCell[] = activeWarehouses.map((wh) => {
      const key = `${wh.id}::${item.id}`;
      const onHand = qtyByKey.get(key) ?? 0;
      const hasHistory = hasHistoryByKey.has(key);
      totalOnHand += onHand;
      const cellLow =
        item.reorder_level_base_units > 0 && hasHistory && onHand <= item.reorder_level_base_units;
      if (cellLow) {
        anyLow = true;
      }
      return {
        warehouse_id: wh.id,
        warehouse_name: wh.name,
        branch_id: wh.branch_id,
        branch_name: wh.branch_name,
        on_hand_base_units: onHand,
        is_low_stock: cellLow,
      };
    });

    const isLow = item.reorder_level_base_units > 0 && anyLow;
    if (isLow) {
      lowStockItemCount += 1;
    }

    return {
      item_id: item.id,
      sku: item.sku,
      barcode: item.barcode,
      name: item.name,
      base_unit: item.base_unit,
      sale_price_piasters: item.sale_price_piasters,
      reorder_level_base_units: item.reorder_level_base_units,
      total_on_hand_base_units: totalOnHand,
      is_low_stock: isLow,
      by_warehouse: byWarehouse,
    };
  });

  return {
    warehouses: activeWarehouses.map((w) => ({
      warehouse_id: w.id,
      warehouse_name: w.name,
      branch_id: w.branch_id,
      branch_name: w.branch_name,
    })),
    items,
    low_stock_item_count: lowStockItemCount,
  };
}

/**
 * Verifies exact 0-unit parity between local SQLite warehouse balances and cloud-synced stock matrix.
 */
export function verifyBranchStockMatrixParity(
  db: DatabaseSync,
  cloudMatrix: CloudBranchStockMatrix,
): StockMatrixParityReport {
  const localRows = db
    .prepare(
      `SELECT warehouse_id, item_id, COALESCE(SUM(quantity_delta_base_units), 0) AS qty
       FROM stock_movements
       GROUP BY warehouse_id, item_id`,
    )
    .all() as unknown as Array<{ warehouse_id: string; item_id: string; qty: number }>;

  const localMap = new Map<string, number>();
  for (const row of localRows) {
    localMap.set(`${row.warehouse_id}::${row.item_id}`, Number(row.qty));
  }

  const mismatches: StockParityMismatch[] = [];
  let checkedCells = 0;

  for (const item of cloudMatrix.items) {
    for (const cell of item.by_warehouse) {
      checkedCells += 1;
      const localQty = localMap.get(`${cell.warehouse_id}::${item.item_id}`) ?? 0;
      if (localQty !== cell.on_hand_base_units) {
        mismatches.push({
          warehouse_id: cell.warehouse_id,
          item_id: item.item_id,
          local_qty: localQty,
          cloud_qty: cell.on_hand_base_units,
          diff: cell.on_hand_base_units - localQty,
        });
      }
    }
  }

  return {
    ok: mismatches.length === 0,
    checked_cells: checkedCells,
    mismatches,
  };
}
