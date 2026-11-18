import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface RecipeLineCostBreakdown {
  ingredientItemId: string;
  ingredientName: string;
  quantityBaseUnits: number;
  yieldFactorBps: number;
  effectiveQtyExact: number;
  avgCostMilliPiasters: number;
  exactCostMilliPiasters: number;
}

export interface RecipeCostCalculation {
  parentItemId: string;
  variantKey: string;
  orderQty: number;
  recipeId: string;
  totalExactCostMilliPiasters: number;
  lines: RecipeLineCostBreakdown[];
}

export interface DeductOrderRecipeOptions {
  warehouseId: string;
  branchId: string;
  parentItemId: string;
  variantKey?: string;
  orderQty: number;
  modifierIds?: string[];
  referenceType: string;
  referenceId: string;
  actorType?: 'user' | 'ai_agent' | 'system';
  createdBy?: string | null;
  idempotencyKeyPrefix: string;
}

export interface DeductedIngredientLine {
  movementId: string;
  ingredientItemId: string;
  quantityDeltaBaseUnits: number;
  unitCostMilliPiasters: number;
  exactCostMilliPiasters: number;
  bookedCostPiasters: number;
  remainderAfterMilliPiasters: number;
  newOnHandBaseUnits: number;
  auto86Triggered: boolean;
}

export interface DeductOrderRecipeResult {
  parentItemId: string;
  variantKey: string;
  orderQty: number;
  totalExactCostMilliPiasters: number;
  totalBookedCostPiasters: number;
  deductions: DeductedIngredientLine[];
}

export interface ItemProjectionResult {
  itemId: string;
  qtyBaseUnits: number;
  avgCostMilliPiasters: number;
  totalValuationPiasters: number;
}

export interface ItemBalanceEntry {
  itemId: string;
  sku: string;
  name: string;
  itemType: string;
  baseUnit: string;
  onHandBaseUnits: number;
  reservedBaseUnits: number;
  availableToSell: number;
  isAvailable: boolean;
  availabilityReason: string | null;
  avgCostMilliPiasters: number;
  costRemainderMilliPiasters: number;
}

interface RecipeLineRow {
  ingredient_item_id: string;
  ingredient_name: string;
  quantity_base_units: number;
  yield_factor_bps: number;
  avg_cost_milli_piasters: number;
}

interface ModifierRow {
  id: string;
  modifier_behavior: 'add' | 'free_note' | 'exclude';
  linked_ingredient_item_id: string | null;
  linked_quantity_base_units: number;
}

function getEffectiveIngredientLines(
  db: DatabaseSync,
  parentItemId: string,
  variantKey: string,
  modifierIds: string[] = [],
): { recipeId: string; lines: RecipeLineRow[] } {
  const recipe = db
    .prepare('SELECT id FROM recipes WHERE parent_item_id = ? AND variant_key = ?')
    .get(parentItemId, variantKey) as { id: string } | undefined;

  if (!recipe) {
    throw new Error(`Recipe not found for item ${parentItemId} (variant_key=${variantKey})`);
  }

  const baseLines = db
    .prepare(
      `SELECT rl.ingredient_item_id,
              i.name AS ingredient_name,
              rl.quantity_base_units,
              rl.yield_factor_bps,
              i.avg_cost_milli_piasters
       FROM recipe_lines rl
       JOIN items i ON i.id = rl.ingredient_item_id
       WHERE rl.recipe_id = ? AND rl.modifier_id IS NULL
       ORDER BY rl.rowid ASC`,
    )
    .all(recipe.id) as unknown as RecipeLineRow[];

  if (modifierIds.length === 0) {
    return { recipeId: recipe.id, lines: baseLines };
  }

  const excludedIngredients = new Set<string>();
  const addedLines: RecipeLineRow[] = [];

  for (const modId of modifierIds) {
    const mod = db
      .prepare(
        `SELECT id, modifier_behavior, linked_ingredient_item_id, linked_quantity_base_units
         FROM modifiers
         WHERE id = ?`,
      )
      .get(modId) as ModifierRow | undefined;

    if (!mod || !mod.linked_ingredient_item_id) {
      continue;
    }
    if (mod.modifier_behavior === 'exclude') {
      excludedIngredients.add(mod.linked_ingredient_item_id);
    } else if (mod.modifier_behavior === 'add' && mod.linked_quantity_base_units > 0) {
      const ing = db
        .prepare('SELECT name, avg_cost_milli_piasters FROM items WHERE id = ?')
        .get(mod.linked_ingredient_item_id) as
        | { name: string; avg_cost_milli_piasters: number }
        | undefined;
      if (ing) {
        addedLines.push({
          ingredient_item_id: mod.linked_ingredient_item_id,
          ingredient_name: ing.name,
          quantity_base_units: mod.linked_quantity_base_units,
          yield_factor_bps: 10000,
          avg_cost_milli_piasters: ing.avg_cost_milli_piasters,
        });
      }
    }
  }

  const filtered = baseLines.filter((line) => !excludedIngredients.has(line.ingredient_item_id));
  return { recipeId: recipe.id, lines: [...filtered, ...addedLines] };
}

/**
 * Computes fractional effective ingredient quantities and milli-piaster recipe costs
 * without per-line Math.ceil rounding (§3.1).
 */
export function calculateRecipeCostAndRequirements(
  db: DatabaseSync,
  parentItemId: string,
  orderQty = 1,
  variantKey = 'BASE',
  modifierIds: string[] = [],
): RecipeCostCalculation {
  if (!Number.isInteger(orderQty) || orderQty <= 0) {
    throw new Error('orderQty must be a positive integer');
  }

  const { recipeId, lines } = getEffectiveIngredientLines(db, parentItemId, variantKey, modifierIds);

  let totalExactCostMilliPiasters = 0;
  const breakdown: RecipeLineCostBreakdown[] = [];

  for (const line of lines) {
    const effectiveQtyExact = (line.quantity_base_units * orderQty * 10000) / line.yield_factor_bps;
    const exactCostMilliPiasters =
      (line.quantity_base_units * orderQty * 10000 * line.avg_cost_milli_piasters) /
      line.yield_factor_bps;
    totalExactCostMilliPiasters += exactCostMilliPiasters;
    breakdown.push({
      ingredientItemId: line.ingredient_item_id,
      ingredientName: line.ingredient_name,
      quantityBaseUnits: line.quantity_base_units * orderQty,
      yieldFactorBps: line.yield_factor_bps,
      effectiveQtyExact,
      avgCostMilliPiasters: line.avg_cost_milli_piasters,
      exactCostMilliPiasters,
    });
  }

  return {
    parentItemId,
    variantKey,
    orderQty,
    recipeId,
    totalExactCostMilliPiasters,
    lines: breakdown,
  };
}

/**
 * Deducts recipe ingredient stock in stock_movements while carrying sub-piaster remainders
 * in items.cost_remainder_milli_piasters so cumulative rounding error remains <= 1000 milli-piasters.
 */
export function deductOrderRecipeStock(
  db: DatabaseSync,
  options: DeductOrderRecipeOptions,
): DeductOrderRecipeResult {
  const variantKey = options.variantKey ?? 'BASE';
  const calc = calculateRecipeCostAndRequirements(
    db,
    options.parentItemId,
    options.orderQty,
    variantKey,
    options.modifierIds ?? [],
  );

  const actorType = options.actorType ?? 'system';
  const createdBy = options.createdBy ?? null;
  const nowIso = new Date().toISOString();

  const deductions: DeductedIngredientLine[] = [];
  let totalBookedCostPiasters = 0;

  for (let i = 0; i < calc.lines.length; i += 1) {
    const line = calc.lines[i];
    if (!line) continue;

    const itemRow = db
      .prepare(
        `SELECT avg_cost_milli_piasters, cost_remainder_milli_piasters, auto_86_on_zero_stock
         FROM items
         WHERE id = ?`,
      )
      .get(line.ingredientItemId) as {
      avg_cost_milli_piasters: number;
      cost_remainder_milli_piasters: number;
      auto_86_on_zero_stock: number;
    };

    const exactMilliRounded = Math.round(line.exactCostMilliPiasters);
    const accumulatedMilli = exactMilliRounded + itemRow.cost_remainder_milli_piasters;
    const bookedCostPiasters = Math.max(0, Math.round(accumulatedMilli / 1000));
    const newRemainderMilli = accumulatedMilli - bookedCostPiasters * 1000;

    const qtyToDeduct = Math.max(1, Math.round(line.effectiveQtyExact));
    const movementId = `mov_${crypto.randomUUID()}`;
    const movementIdemKey = `${options.idempotencyKeyPrefix}:${i}:${line.ingredientItemId}`;

    db.prepare(
      `INSERT INTO stock_movements (
        id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
        unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
        cost_basis, reference_type, reference_id, void_of_movement_id,
        idempotency_key, actor_type, created_by, created_at
      ) VALUES (?, ?, ?, 'sale_deduction', ?, ?, ?, ?, 'avg_cost', ?, ?, NULL, ?, ?, ?, ?)`,
    ).run(
      movementId,
      options.warehouseId,
      line.ingredientItemId,
      -qtyToDeduct,
      itemRow.avg_cost_milli_piasters,
      bookedCostPiasters,
      newRemainderMilli,
      options.referenceType,
      options.referenceId,
      movementIdemKey,
      actorType,
      createdBy,
      nowIso,
    );

    db.prepare('UPDATE items SET cost_remainder_milli_piasters = ? WHERE id = ?').run(
      newRemainderMilli,
      line.ingredientItemId,
    );

    const balanceRow = db
      .prepare(
        `SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty
         FROM stock_movements
         WHERE warehouse_id = ? AND item_id = ?`,
      )
      .get(options.warehouseId, line.ingredientItemId) as { qty: number };

    if (balanceRow.qty < 0) {
      db.prepare(
        `INSERT INTO negative_stock_alerts (
          id, warehouse_id, item_id, stock_at_alert_base_units, trigger_order_id, is_resolved, created_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
      ).run(
        `nsa_${crypto.randomUUID()}`,
        options.warehouseId,
        line.ingredientItemId,
        balanceRow.qty,
        options.referenceId,
        nowIso,
      );
    }

    let auto86Triggered = false;
    if (balanceRow.qty <= 0 && itemRow.auto_86_on_zero_stock === 1) {
      auto86Triggered = true;
      const prevAvail = db
        .prepare('SELECT reason FROM item_availability WHERE item_id = ? AND branch_id = ?')
        .get(line.ingredientItemId, options.branchId) as { reason: string | null } | undefined;

      db.prepare(
        `INSERT INTO item_availability (
          id, item_id, branch_id, is_available, reason, actor_type, updated_by, approved_by_user_id, updated_at
        ) VALUES (?, ?, ?, 0, 'sold_out', ?, ?, NULL, ?)
        ON CONFLICT(item_id, branch_id) DO UPDATE SET
          is_available = 0,
          reason = 'sold_out',
          actor_type = excluded.actor_type,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at`,
      ).run(
        `avail_${crypto.randomUUID()}`,
        line.ingredientItemId,
        options.branchId,
        actorType,
        createdBy,
        nowIso,
      );

      db.prepare(
        `INSERT INTO item_availability_log (
          id, item_id, branch_id, reason, previous_reason, actor_type, approved_by_user_id, changed_by, changed_at
        ) VALUES (?, ?, ?, 'auto_86', ?, ?, NULL, ?, ?)`,
      ).run(
        `avlog_${crypto.randomUUID()}`,
        line.ingredientItemId,
        options.branchId,
        prevAvail?.reason ?? null,
        actorType,
        createdBy,
        nowIso,
      );
    }

    totalBookedCostPiasters += bookedCostPiasters;
    deductions.push({
      movementId,
      ingredientItemId: line.ingredientItemId,
      quantityDeltaBaseUnits: -qtyToDeduct,
      unitCostMilliPiasters: itemRow.avg_cost_milli_piasters,
      exactCostMilliPiasters: line.exactCostMilliPiasters,
      bookedCostPiasters,
      remainderAfterMilliPiasters: newRemainderMilli,
      newOnHandBaseUnits: balanceRow.qty,
      auto86Triggered,
    });
  }

  return {
    parentItemId: options.parentItemId,
    variantKey,
    orderQty: options.orderQty,
    totalExactCostMilliPiasters: calc.totalExactCostMilliPiasters,
    totalBookedCostPiasters,
    deductions,
  };
}

/**
 * Rebuilds an item's weighted average cost projection (avg_cost_milli_piasters)
 * strictly from the append-only stock_movements ledger.
 */
export function rebuildItemCostProjection(
  db: DatabaseSync,
  itemId: string,
  warehouseId?: string,
): ItemProjectionResult {
  const movements = warehouseId
    ? (db
        .prepare(
          `SELECT movement_type, quantity_delta_base_units, unit_cost_milli_piasters
           FROM stock_movements
           WHERE item_id = ? AND warehouse_id = ?
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(itemId, warehouseId) as Array<{
        movement_type: string;
        quantity_delta_base_units: number;
        unit_cost_milli_piasters: number;
      }>)
    : (db
        .prepare(
          `SELECT movement_type, quantity_delta_base_units, unit_cost_milli_piasters
           FROM stock_movements
           WHERE item_id = ?
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(itemId) as Array<{
        movement_type: string;
        quantity_delta_base_units: number;
        unit_cost_milli_piasters: number;
      }>);

  let runningQty = 0;
  let runningAvgCostMilli = 0;

  for (const mv of movements) {
    const isInboundCosting =
      mv.quantity_delta_base_units > 0 &&
      (mv.movement_type === 'opening' ||
        mv.movement_type === 'purchase' ||
        mv.movement_type === 'transfer_in' ||
        mv.movement_type === 'reconciliation_adjustment');

    if (isInboundCosting) {
      if (runningQty > 0) {
        const currentValMilli = runningQty * runningAvgCostMilli;
        const incomingValMilli = mv.quantity_delta_base_units * mv.unit_cost_milli_piasters;
        const nextQty = runningQty + mv.quantity_delta_base_units;
        runningAvgCostMilli =
          nextQty > 0 ? Math.round((currentValMilli + incomingValMilli) / nextQty) : mv.unit_cost_milli_piasters;
        runningQty = nextQty;
      } else {
        runningQty += mv.quantity_delta_base_units;
        runningAvgCostMilli = mv.unit_cost_milli_piasters;
      }
    } else {
      runningQty += mv.quantity_delta_base_units;
    }
  }

  db.prepare('UPDATE items SET avg_cost_milli_piasters = ? WHERE id = ?').run(
    Math.max(0, runningAvgCostMilli),
    itemId,
  );

  return {
    itemId,
    qtyBaseUnits: runningQty,
    avgCostMilliPiasters: Math.max(0, runningAvgCostMilli),
    totalValuationPiasters: Math.round((runningQty * Math.max(0, runningAvgCostMilli)) / 1000),
  };
}

/**
 * Computes live stock balances, open-order reservations, and available_to_sell per item
 * for a given warehouse and branch.
 */
export function computeAvailableToSell(
  db: DatabaseSync,
  warehouseId: string,
  branchId: string,
): ItemBalanceEntry[] {
  const items = db
    .prepare(
      `SELECT i.id, i.sku, i.name, i.item_type, i.base_unit,
              i.avg_cost_milli_piasters, i.cost_remainder_milli_piasters,
              COALESCE(SUM(sm.quantity_delta_base_units), 0) AS on_hand_base_units,
              ia.is_available AS avail_flag,
              ia.reason AS avail_reason
       FROM items i
       LEFT JOIN stock_movements sm
         ON sm.item_id = i.id AND sm.warehouse_id = ?
       LEFT JOIN item_availability ia
         ON ia.item_id = i.id AND ia.branch_id = ?
       WHERE i.is_active = 1
       GROUP BY i.id, i.sku, i.name, i.item_type, i.base_unit,
                i.avg_cost_milli_piasters, i.cost_remainder_milli_piasters,
                ia.is_available, ia.reason
       ORDER BY i.sku ASC`,
    )
    .all(warehouseId, branchId) as Array<{
    id: string;
    sku: string;
    name: string;
    item_type: string;
    base_unit: string;
    avg_cost_milli_piasters: number;
    cost_remainder_milli_piasters: number;
    on_hand_base_units: number;
    avail_flag: number | null;
    avail_reason: string | null;
  }>;

  const reservedRows = db
    .prepare(
      `SELECT oi.item_id, COALESCE(SUM(oi.quantity), 0) AS reserved_qty
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.branch_id = ?
         AND o.status IN ('open', 'on_hold', 'partially_paid')
         AND oi.voided_at IS NULL
       GROUP BY oi.item_id`,
    )
    .all(branchId) as Array<{ item_id: string; reserved_qty: number }>;

  const reservedMap = new Map<string, number>();
  for (const r of reservedRows) {
    reservedMap.set(r.item_id, r.reserved_qty);
  }

  return items.map((row) => {
    const reserved = reservedMap.get(row.id) ?? 0;
    const isAvailable = row.avail_flag === null ? true : row.avail_flag === 1;
    const availableToSell = isAvailable ? Math.max(0, row.on_hand_base_units - reserved) : 0;
    return {
      itemId: row.id,
      sku: row.sku,
      name: row.name,
      itemType: row.item_type,
      baseUnit: row.base_unit,
      onHandBaseUnits: row.on_hand_base_units,
      reservedBaseUnits: reserved,
      availableToSell,
      isAvailable,
      availabilityReason: row.avail_reason,
      avgCostMilliPiasters: row.avg_cost_milli_piasters,
      costRemainderMilliPiasters: row.cost_remainder_milli_piasters,
    };
  });
}
