import crypto from 'node:crypto';
import { defineAction } from '@nexcore/core';
import { calculateRecipeCostAndRequirements } from '../costing-engine.js';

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
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') throw new Error(`${field} must be a string`);
  const t = val.trim();
  return t === '' ? undefined : t;
}

// ============================================================
// 1. inventory.recipe.list
// ============================================================
export interface RecipeListInput {
  item_id?: string;
}

export interface RecipeListEntry {
  recipe_id: string;
  parent_item_id: string;
  parent_item_sku: string;
  parent_item_name: string;
  sale_price_piasters: number;
  variant_key: string;
  notes: string | null;
  updated_at: string;
  total_exact_cost_milli_piasters: number;
  food_cost_piasters: number;
  gross_margin_piasters: number;
  gross_margin_bps: number;
  lines: Array<{
    id: string;
    ingredient_item_id: string;
    ingredient_sku: string;
    ingredient_name: string;
    base_unit: string;
    quantity_base_units: number;
    yield_factor_bps: number;
    avg_cost_milli_piasters: number;
    exact_cost_milli_piasters: number;
  }>;
}

export interface RecipeListOutput {
  recipes: RecipeListEntry[];
  recipe_parent_items: Array<{
    id: string;
    sku: string;
    name: string;
    item_type: string;
    sale_price_piasters: number;
  }>;
  ingredient_items: Array<{
    id: string;
    sku: string;
    name: string;
    base_unit: string;
    avg_cost_milli_piasters: number;
  }>;
}

export const inventoryRecipeListAction = defineAction<RecipeListInput, RecipeListOutput>({
  name: 'inventory.recipe.list',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  additionalPermissionCodes: ['inventory.recipe.manage', 'pos.order.read'],
  description: 'Lists recipes with live milli-piaster food cost, yield factor, and gross margin calculations.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'recipes',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'inventory.recipe.list');
    return { item_id: optionalString(obj, 'item_id') };
  },
  getEntityId: (input) => input.item_id ?? 'recipes_list',
  handler(ctx, input) {
    const recipeRows = ctx.db
      .prepare(
        `SELECT r.id AS recipe_id,
                r.parent_item_id,
                p.sku AS parent_item_sku,
                p.name AS parent_item_name,
                p.sale_price_piasters,
                r.variant_key,
                r.notes,
                r.updated_at
         FROM recipes r
         JOIN items p ON p.id = r.parent_item_id
         WHERE (? IS NULL OR r.parent_item_id = ?)
         ORDER BY p.name ASC, r.variant_key ASC`,
      )
      .all(input.item_id ?? null, input.item_id ?? null) as Array<{
      recipe_id: string;
      parent_item_id: string;
      parent_item_sku: string;
      parent_item_name: string;
      sale_price_piasters: number;
      variant_key: string;
      notes: string | null;
      updated_at: string;
    }>;

    const lineStmt = ctx.db.prepare(
      `SELECT rl.id,
              rl.ingredient_item_id,
              ing.sku AS ingredient_sku,
              ing.name AS ingredient_name,
              ing.base_unit,
              rl.quantity_base_units,
              rl.yield_factor_bps,
              ing.avg_cost_milli_piasters
       FROM recipe_lines rl
       JOIN items ing ON ing.id = rl.ingredient_item_id
       WHERE rl.recipe_id = ?
       ORDER BY rl.rowid ASC`,
    );

    const recipes: RecipeListEntry[] = recipeRows.map((r) => {
      const calc = calculateRecipeCostAndRequirements(
        ctx.db,
        r.parent_item_id,
        1,
        r.variant_key,
        [],
      );
      const rawLines = lineStmt.all(r.recipe_id) as Array<{
        id: string;
        ingredient_item_id: string;
        ingredient_sku: string;
        ingredient_name: string;
        base_unit: string;
        quantity_base_units: number;
        yield_factor_bps: number;
        avg_cost_milli_piasters: number;
      }>;
      const calcByIng = new Map(calc.lines.map((l) => [l.ingredientItemId, l.exactCostMilliPiasters]));
      const foodCostPiasters = Math.round(calc.totalExactCostMilliPiasters / 1000);
      const grossMarginPiasters = Number(r.sale_price_piasters) - foodCostPiasters;
      const grossMarginBps =
        Number(r.sale_price_piasters) > 0
          ? Math.round((grossMarginPiasters * 10000) / Number(r.sale_price_piasters))
          : 0;

      return {
        ...r,
        sale_price_piasters: Number(r.sale_price_piasters),
        total_exact_cost_milli_piasters: calc.totalExactCostMilliPiasters,
        food_cost_piasters: foodCostPiasters,
        gross_margin_piasters: grossMarginPiasters,
        gross_margin_bps: grossMarginBps,
        lines: rawLines.map((l) => ({
          ...l,
          quantity_base_units: Number(l.quantity_base_units),
          yield_factor_bps: Number(l.yield_factor_bps),
          avg_cost_milli_piasters: Number(l.avg_cost_milli_piasters),
          exact_cost_milli_piasters:
            calcByIng.get(l.ingredient_item_id) ??
            Math.round(
              ((Number(l.quantity_base_units) * 10000) / Number(l.yield_factor_bps)) *
                Number(l.avg_cost_milli_piasters),
            ),
        })),
      };
    });

    const recipeParentItems = ctx.db
      .prepare(
        `SELECT id, sku, name, item_type, sale_price_piasters
         FROM items
         WHERE is_active = 1 AND item_type IN ('recipe_item', 'ready_item')
         ORDER BY name ASC`,
      )
      .all() as RecipeListOutput['recipe_parent_items'];

    const ingredientItems = ctx.db
      .prepare(
        `SELECT id, sku, name, base_unit, avg_cost_milli_piasters
         FROM items
         WHERE is_active = 1
         ORDER BY name ASC`,
      )
      .all() as RecipeListOutput['ingredient_items'];

    return {
      recipes,
      recipe_parent_items: recipeParentItems,
      ingredient_items: ingredientItems,
    };
  },
});

// ============================================================
// 2. inventory.modifier.list
// ============================================================
export interface ModifierListOutput {
  groups: Array<{
    id: string;
    name: string;
    min_select: number;
    max_select: number;
    modifiers: Array<{
      id: string;
      name: string;
      modifier_behavior: 'add' | 'free_note' | 'exclude';
      price_piasters: number;
      linked_ingredient_item_id: string | null;
      linked_quantity_base_units: number;
    }>;
    linked_items: Array<{ item_id: string; item_name: string; sort_order: number }>;
  }>;
}

export const inventoryModifierListAction = defineAction<Record<string, never>, ModifierListOutput>({
  name: 'inventory.modifier.list',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  additionalPermissionCodes: ['inventory.item.manage', 'pos.order.read'],
  description: 'Lists modifier groups, options, and linked menu items.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'modifier_groups',
  validate() {
    return {};
  },
  getEntityId: () => 'modifier_groups_list',
  handler(ctx) {
    const groups = ctx.db
      .prepare('SELECT id, name, min_select, max_select FROM modifier_groups ORDER BY name ASC')
      .all() as Array<{ id: string; name: string; min_select: number; max_select: number }>;

    const modStmt = ctx.db.prepare(
      `SELECT id, name, modifier_behavior, price_piasters,
              linked_ingredient_item_id, linked_quantity_base_units
       FROM modifiers
       WHERE group_id = ?
       ORDER BY rowid ASC`,
    );

    const linkStmt = ctx.db.prepare(
      `SELECT img.item_id, i.name AS item_name, img.sort_order
       FROM item_modifier_groups img
       JOIN items i ON i.id = img.item_id
       WHERE img.group_id = ?
       ORDER BY img.sort_order ASC, i.name ASC`,
    );

    return {
      groups: groups.map((g) => ({
        ...g,
        modifiers: modStmt.all(g.id) as ModifierListOutput['groups'][number]['modifiers'],
        linked_items: linkStmt.all(g.id) as ModifierListOutput['groups'][number]['linked_items'],
      })),
    };
  },
});

// ============================================================
// 3. inventory.modifier.attachToItem
// ============================================================
export interface ModifierAttachInput {
  item_id: string;
  group_id: string;
  attach: boolean;
  sort_order: number;
}

export interface ModifierAttachOutput {
  item_id: string;
  group_id: string;
  attached: boolean;
  sort_order: number;
}

export const inventoryModifierAttachToItemAction = defineAction<
  ModifierAttachInput,
  ModifierAttachOutput
>({
  name: 'inventory.modifier.attachToItem',
  module: 'inventory',
  permissionCode: 'inventory.item.manage',
  description: 'Links or unlinks a modifier group to a catalog item.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'item_modifier_groups',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.modifier.attachToItem');
    const attachRaw = obj['attach'];
    const attach = attachRaw === undefined ? true : attachRaw === true || attachRaw === 1 || attachRaw === 'true';
    const sortOrder = typeof obj['sort_order'] === 'number' && Number.isInteger(obj['sort_order']) ? obj['sort_order'] : 0;
    return {
      item_id: requireString(obj, 'item_id', 'inventory.modifier.attachToItem'),
      group_id: requireString(obj, 'group_id', 'inventory.modifier.attachToItem'),
      attach,
      sort_order: sortOrder,
    };
  },
  getEntityId: (input) => `${input.item_id}:${input.group_id}`,
  handler(ctx, input) {
    if (input.attach) {
      ctx.db
        .prepare(
          `INSERT INTO item_modifier_groups (item_id, group_id, sort_order)
           VALUES (?, ?, ?)
           ON CONFLICT(item_id, group_id) DO UPDATE SET sort_order = excluded.sort_order`,
        )
        .run(input.item_id, input.group_id, input.sort_order);
    } else {
      ctx.db
        .prepare('DELETE FROM item_modifier_groups WHERE item_id = ? AND group_id = ?')
        .run(input.item_id, input.group_id);
    }
    return {
      item_id: input.item_id,
      group_id: input.group_id,
      attached: input.attach,
      sort_order: input.sort_order,
    };
  },
});

// ============================================================
// 4. inventory.duplicateGuard.check (ERPNext draft_link_guard pattern)
// ============================================================
export interface DuplicateGuardInput {
  check_type: 'purchase' | 'transfer';
  supplier_id?: string;
  invoice_number?: string;
  total_piasters?: number;
  from_warehouse_id?: string;
  to_warehouse_id?: string;
  item_ids?: string[];
}

export interface DuplicateGuardOutput {
  has_duplicate: boolean;
  warnings: string[];
  matches: Array<Record<string, unknown>>;
}

export const inventoryDuplicateGuardCheckAction = defineAction<
  DuplicateGuardInput,
  DuplicateGuardOutput
>({
  name: 'inventory.duplicateGuard.check',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  additionalPermissionCodes: ['inventory.purchase.create'],
  description: 'Detects potential duplicate supplier invoices or in-transit branch transfers before submission.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'duplicate_guard',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.duplicateGuard.check');
    const checkType = requireString(obj, 'check_type', 'inventory.duplicateGuard.check');
    if (checkType !== 'purchase' && checkType !== 'transfer') {
      throw new Error("check_type must be 'purchase' or 'transfer'");
    }
    const itemIds = Array.isArray(obj['item_ids'])
      ? obj['item_ids'].map((id) => String(id).trim()).filter(Boolean)
      : [];
    const totalPiasters =
      typeof obj['total_piasters'] === 'number' && Number.isInteger(obj['total_piasters'])
        ? obj['total_piasters']
        : undefined;
    return {
      check_type: checkType,
      supplier_id: optionalString(obj, 'supplier_id'),
      invoice_number: optionalString(obj, 'invoice_number'),
      total_piasters: totalPiasters,
      from_warehouse_id: optionalString(obj, 'from_warehouse_id'),
      to_warehouse_id: optionalString(obj, 'to_warehouse_id'),
      item_ids: itemIds,
    };
  },
  getEntityId: (input) => `${input.check_type}:${crypto.randomUUID().slice(0, 8)}`,
  handler(ctx, input) {
    const warnings: string[] = [];
    const matches: Array<Record<string, unknown>> = [];

    if (input.check_type === 'purchase') {
      if (input.supplier_id && input.invoice_number) {
        const exact = ctx.db
          .prepare(
            `SELECT id, invoice_number, invoice_date, total_piasters, status
             FROM purchase_invoices
             WHERE supplier_id = ? AND invoice_number = ?`,
          )
          .all(input.supplier_id, input.invoice_number) as Array<Record<string, unknown>>;
        for (const row of exact) {
          matches.push({ match_kind: 'exact_invoice_number', ...row });
          warnings.push('DUPLICATE_SUPPLIER_INVOICE_NUMBER');
        }
      }
      if (input.supplier_id && input.total_piasters !== undefined && input.total_piasters > 0) {
        const recentSameTotal = ctx.db
          .prepare(
            `SELECT id, invoice_number, invoice_date, total_piasters, status
             FROM purchase_invoices
             WHERE supplier_id = ? AND total_piasters = ? AND status <> 'reversed'
             ORDER BY created_at DESC
             LIMIT 3`,
          )
          .all(input.supplier_id, input.total_piasters) as Array<Record<string, unknown>>;
        for (const row of recentSameTotal) {
          if (!matches.some((m) => m['id'] === row['id'])) {
            matches.push({ match_kind: 'same_supplier_amount', ...row });
            warnings.push('SIMILAR_SUPPLIER_INVOICE_EXISTS');
          }
        }
      }
    } else if (input.from_warehouse_id && input.to_warehouse_id) {
      const transferRows = ctx.db
        .prepare(
          `SELECT key, value_json
           FROM settings
           WHERE key LIKE 'stock_transfer:%'`,
        )
        .all() as Array<{ key: string; value_json: string }>;

      const reqItems = new Set(input.item_ids ?? []);
      for (const tr of transferRows) {
        try {
          const parsed = JSON.parse(tr.value_json) as {
            transfer_id?: string;
            status?: string;
            from_warehouse_id?: string;
            to_warehouse_id?: string;
            dispatched_at?: string;
            items?: Array<{ item_id?: string }>;
          };
          if (
            parsed.status === 'dispatched' &&
            parsed.from_warehouse_id === input.from_warehouse_id &&
            parsed.to_warehouse_id === input.to_warehouse_id
          ) {
            const trItems = (parsed.items ?? []).map((i) => i.item_id ?? '').filter(Boolean);
            const overlaps =
              reqItems.size === 0 || trItems.some((id) => reqItems.has(id));
            if (overlaps) {
              matches.push({
                match_kind: 'in_transit_transfer',
                transfer_id: parsed.transfer_id ?? tr.key.replace('stock_transfer:', ''),
                dispatched_at: parsed.dispatched_at ?? null,
                item_ids: trItems,
              });
              warnings.push('IN_TRANSIT_TRANSFER_EXISTS');
            }
          }
        } catch {
          // ignore malformed setting
        }
      }
    }

    return {
      has_duplicate: matches.length > 0,
      warnings: Array.from(new Set(warnings)),
      matches,
    };
  },
});
