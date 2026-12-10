import type { DatabaseSync } from 'node:sqlite';
import { isV26SchemaApplied } from '@nexcore/database';

export interface LowStockWarehouseAlert {
  item_id: string;
  sku: string;
  name: string;
  warehouse_id: string;
  branch_id: string;
  on_hand_base_units: number;
  reorder_level_base_units: number;
}

export interface LowStockSummaryResult {
  branch_id: string | null;
  low_stock_item_count: number;
  low_stock_item_ids: string[];
  alerts: LowStockWarehouseAlert[];
}

/**
 * Unified single source of truth for low-stock evaluation across NexStock, NexPulse, and NexReports.
 * Evaluates strictly per `(warehouse_id, item_id)` with `hasHistory` (`COUNT(*) > 0` in `stock_movements`)
 * so unstocked warehouses never emit false low-stock alerts.
 */
export function computeLowStockSummary(
  db: DatabaseSync,
  options?: { branchId?: string | null; warehouseId?: string | null },
): LowStockSummaryResult {
  const normalizedBranchId =
    options?.branchId && options.branchId.trim() !== '' && options.branchId.trim() !== 'all'
      ? options.branchId.trim()
      : null;
  const normalizedWarehouseId =
    options?.warehouseId && options.warehouseId.trim() !== '' ? options.warehouseId.trim() : null;

  const whClauses: string[] = ['w.is_active = 1'];
  const whParams: string[] = [];
  if (normalizedBranchId) {
    whClauses.push('w.branch_id = ?');
    whParams.push(normalizedBranchId);
  }
  if (normalizedWarehouseId) {
    whClauses.push('w.id = ?');
    whParams.push(normalizedWarehouseId);
  }

  const warehouses = db
    .prepare(
      `SELECT w.id, w.branch_id
       FROM warehouses w
       WHERE ${whClauses.join(' AND ')}`,
    )
    .all(...whParams) as Array<{ id: string; branch_id: string }>;

  if (warehouses.length === 0) {
    return {
      branch_id: normalizedBranchId,
      low_stock_item_count: 0,
      low_stock_item_ids: [],
      alerts: [],
    };
  }

  const items = db
    .prepare(
      `SELECT id, sku, name, reorder_level_base_units
       FROM items
       WHERE is_active = 1 AND reorder_level_base_units > 0
       ORDER BY name ASC, sku ASC`,
    )
    .all() as Array<{
    id: string;
    sku: string;
    name: string;
    reorder_level_base_units: number;
  }>;

  const balanceRows = db
    .prepare(
      `SELECT warehouse_id, item_id,
              COUNT(*) AS mov_cnt,
              COALESCE(SUM(quantity_delta_base_units), 0) AS qty
       FROM stock_movements
       GROUP BY warehouse_id, item_id`,
    )
    .all() as Array<{
    warehouse_id: string;
    item_id: string;
    mov_cnt: number;
    qty: number;
  }>;

  const balanceMap = new Map<string, { hasHistory: boolean; qty: number }>();
  for (const row of balanceRows) {
    balanceMap.set(`${row.warehouse_id}::${row.item_id}`, {
      hasHistory: Number(row.mov_cnt) > 0,
      qty: Number(row.qty),
    });
  }

  const lowItemIds = new Set<string>();
  const alerts: LowStockWarehouseAlert[] = [];

  for (const item of items) {
    for (const wh of warehouses) {
      const bal = balanceMap.get(`${wh.id}::${item.id}`);
      if (!bal || !bal.hasHistory) {
        continue;
      }
      if (bal.qty <= item.reorder_level_base_units) {
        lowItemIds.add(item.id);
        alerts.push({
          item_id: item.id,
          sku: item.sku,
          name: item.name,
          warehouse_id: wh.id,
          branch_id: wh.branch_id,
          on_hand_base_units: bal.qty,
          reorder_level_base_units: item.reorder_level_base_units,
        });
      }
    }
  }

  return {
    branch_id: normalizedBranchId,
    low_stock_item_count: lowItemIds.size,
    low_stock_item_ids: Array.from(lowItemIds),
    alerts,
  };
}

export interface StockVsGlParityResult {
  branch_id: string | null;
  as_of_date: string | null;
  stock_valuation_piasters: number;
  projected_avg_valuation_piasters: number;
  gl_inventory_asset_piasters: number;
  variance_piasters: number;
  ok: boolean;
}

/**
 * Unified single source of truth for Stock-vs-GL (`acc_1210` `inventory_asset`) parity.
 */
export function computeStockVsGlParity(
  db: DatabaseSync,
  options?: { branchId?: string | null; asOfDate?: string | null },
): StockVsGlParityResult {
  const branchId =
    options?.branchId && options.branchId.trim() !== '' && options.branchId.trim() !== 'all'
      ? options.branchId.trim()
      : null;
  const asOfDate =
    options?.asOfDate && options.asOfDate.trim() !== '' ? options.asOfDate.trim() : null;

  const valRow = db
    .prepare(
      `SELECT COALESCE(SUM(
                CASE
                  WHEN sm.quantity_delta_base_units >= 0 THEN sm.cost_piasters_total
                  ELSE -sm.cost_piasters_total
                END
              ), 0) AS total_piasters
       FROM stock_movements sm
       JOIN warehouses w ON w.id = sm.warehouse_id
       WHERE (? IS NULL OR w.branch_id = ?)
         AND (? IS NULL OR substr(sm.created_at, 1, 10) <= ?)`,
    )
    .get(branchId, branchId, asOfDate, asOfDate) as { total_piasters: number } | undefined;
  const stockValuationPiasters = Number(valRow?.total_piasters ?? 0);

  const v26Applied = isV26SchemaApplied(db);
  let projectedAvgValuationPiasters = 0;

  if (v26Applied && asOfDate === null) {
    const avgRow = db
      .prepare(
        `SELECT COALESCE(SUM(ROUND(wic.qty_base_units * wic.avg_cost_milli_piasters / 1000.0)), 0) AS projected_piasters
         FROM warehouse_item_costs wic
         JOIN warehouses w ON w.id = wic.warehouse_id
         WHERE (? IS NULL OR w.branch_id = ?)`,
      )
      .get(branchId, branchId) as { projected_piasters: number } | undefined;
    projectedAvgValuationPiasters = Number(avgRow?.projected_piasters ?? 0);
  } else if (v26Applied && asOfDate !== null) {
    const avgRow = db
      .prepare(
        `SELECT COALESCE(SUM(ROUND(b.qty * COALESCE(wic.avg_cost_milli_piasters, i.avg_cost_milli_piasters) / 1000.0)), 0) AS projected_piasters
         FROM (
           SELECT sm.warehouse_id, sm.item_id, SUM(sm.quantity_delta_base_units) AS qty
           FROM stock_movements sm
           JOIN warehouses w ON w.id = sm.warehouse_id
           WHERE (? IS NULL OR w.branch_id = ?)
             AND substr(sm.created_at, 1, 10) <= ?
           GROUP BY sm.warehouse_id, sm.item_id
         ) b
         JOIN items i ON i.id = b.item_id
         LEFT JOIN warehouse_item_costs wic
           ON wic.warehouse_id = b.warehouse_id AND wic.item_id = b.item_id`,
      )
      .get(branchId, branchId, asOfDate) as { projected_piasters: number } | undefined;
    projectedAvgValuationPiasters = Number(avgRow?.projected_piasters ?? 0);
  } else {
    const avgRow = db
      .prepare(
        `SELECT COALESCE(SUM(ROUND(b.qty * i.avg_cost_milli_piasters / 1000.0)), 0) AS projected_piasters
         FROM (
           SELECT sm.item_id, SUM(sm.quantity_delta_base_units) AS qty
           FROM stock_movements sm
           JOIN warehouses w ON w.id = sm.warehouse_id
           WHERE (? IS NULL OR w.branch_id = ?)
             AND (? IS NULL OR substr(sm.created_at, 1, 10) <= ?)
           GROUP BY sm.item_id
         ) b
         JOIN items i ON i.id = b.item_id`,
      )
      .get(branchId, branchId, asOfDate, asOfDate) as { projected_piasters: number } | undefined;
    projectedAvgValuationPiasters = Number(avgRow?.projected_piasters ?? 0);
  }

  const glRow = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS net_piasters
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE a.system_role = 'inventory_asset'
         AND (? IS NULL OR je.branch_id = ?)
         AND (? IS NULL OR je.entry_date <= ?)`,
    )
    .get(branchId, branchId, asOfDate, asOfDate) as { net_piasters: number } | undefined;
  const glInventoryAssetPiasters = Number(glRow?.net_piasters ?? 0);

  const variancePiasters = stockValuationPiasters - glInventoryAssetPiasters;
  return {
    branch_id: branchId,
    as_of_date: asOfDate,
    stock_valuation_piasters: stockValuationPiasters,
    projected_avg_valuation_piasters: projectedAvgValuationPiasters,
    gl_inventory_asset_piasters: glInventoryAssetPiasters,
    variance_piasters: variancePiasters,
    ok: variancePiasters === 0,
  };
}

export interface TransitParityResult {
  branch_id: string | null;
  as_of_date: string | null;
  open_transfers_count: number;
  in_transit_valuation_piasters: number;
  gl_stock_in_transit_piasters: number;
  variance_piasters: number;
  ok: boolean;
}

/**
 * Verifies parity between open `stock_transfers` (`status = 'in_transit'`, `docstatus = 1`)
 * dispatched cost in `stock_transfer_lines` and GL `1220 stock_in_transit` net debit balance.
 */
export function computeTransitParity(
  db: DatabaseSync,
  options?: { branchId?: string | null; asOfDate?: string | null },
): TransitParityResult {
  const branchId =
    options?.branchId && options.branchId.trim() !== '' && options.branchId.trim() !== 'all'
      ? options.branchId.trim()
      : null;
  const asOfDate =
    options?.asOfDate && options.asOfDate.trim() !== '' ? options.asOfDate.trim() : null;

  if (!isV26SchemaApplied(db)) {
    return {
      branch_id: branchId,
      as_of_date: asOfDate,
      open_transfers_count: 0,
      in_transit_valuation_piasters: 0,
      gl_stock_in_transit_piasters: 0,
      variance_piasters: 0,
      ok: true,
    };
  }

  const openCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM stock_transfers t
       WHERE t.status = 'in_transit'
         AND t.docstatus = 1
         AND (? IS NULL OR t.from_branch_id = ?)
         AND (? IS NULL OR substr(COALESCE(t.dispatched_at, t.created_at), 1, 10) <= ?)`,
    )
    .get(branchId, branchId, asOfDate, asOfDate) as { cnt: number } | undefined;

  const transitValRow = db
    .prepare(
      `SELECT COALESCE(SUM(l.dispatched_cost_piasters), 0) AS total_piasters
       FROM stock_transfer_lines l
       JOIN stock_transfers t ON t.id = l.transfer_id
       WHERE t.status = 'in_transit'
         AND t.docstatus = 1
         AND (? IS NULL OR t.from_branch_id = ?)
         AND (? IS NULL OR substr(COALESCE(t.dispatched_at, t.created_at), 1, 10) <= ?)`,
    )
    .get(branchId, branchId, asOfDate, asOfDate) as { total_piasters: number } | undefined;

  const glTransitRow = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS net_piasters
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE a.system_role = 'stock_in_transit'
         AND (? IS NULL OR je.branch_id = ?)
         AND (? IS NULL OR je.entry_date <= ?)`,
    )
    .get(branchId, branchId, asOfDate, asOfDate) as { net_piasters: number } | undefined;

  const inTransitValuationPiasters = Number(transitValRow?.total_piasters ?? 0);
  const glStockInTransitPiasters = Number(glTransitRow?.net_piasters ?? 0);
  const variancePiasters = inTransitValuationPiasters - glStockInTransitPiasters;

  return {
    branch_id: branchId,
    as_of_date: asOfDate,
    open_transfers_count: Number(openCountRow?.cnt ?? 0),
    in_transit_valuation_piasters: inTransitValuationPiasters,
    gl_stock_in_transit_piasters: glStockInTransitPiasters,
    variance_piasters: variancePiasters,
    ok: variancePiasters === 0,
  };
}

const COST_VISIBLE_ROLES = new Set<string>(['owner', 'manager', 'accountant']);

/**
 * Verifies that `warehouseId` exists, is active, and belongs to `branchId` when provided.
 */
export function assertWarehouseBelongsToBranch(
  db: DatabaseSync,
  warehouseId: string,
  branchId?: string | null,
): string {
  const whRow = db
    .prepare('SELECT id, branch_id, is_active FROM warehouses WHERE id = ?')
    .get(warehouseId) as { id: string; branch_id: string; is_active: number } | undefined;
  if (!whRow || whRow.is_active !== 1) {
    throw new Error(`WAREHOUSE_NOT_FOUND_OR_INACTIVE: '${warehouseId}'`);
  }
  const normalizedBranch =
    typeof branchId === 'string' && branchId.trim() !== '' && branchId.trim() !== 'all'
      ? branchId.trim()
      : null;
  if (normalizedBranch && whRow.branch_id !== normalizedBranch) {
    throw new Error(
      `WAREHOUSE_BRANCH_MISMATCH: warehouse '${warehouseId}' belongs to '${whRow.branch_id}', not '${normalizedBranch}'`,
    );
  }
  return whRow.branch_id;
}

/**
 * Returns true only when the executing human or delegated subject user has cost-viewing clearance
 * (`owner`, `manager`, `accountant`) or when invoked internally by `'system'`.
 */
export function canActorViewItemCost(
  db: DatabaseSync,
  actorType: 'user' | 'ai_agent' | 'system',
  actorId?: string | null,
  subjectUserId?: string | null,
): boolean {
  if (actorType === 'system') {
    return true;
  }
  const effectiveUserId =
    actorType === 'ai_agent' ? (subjectUserId ?? actorId ?? null) : (actorId ?? null);
  if (!effectiveUserId) {
    return false;
  }
  const row = db
    .prepare(
      `SELECT r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1`,
    )
    .get(effectiveUserId) as { role_code: string } | undefined;
  return Boolean(row && COST_VISIBLE_ROLES.has(row.role_code));
}

