import crypto from 'node:crypto';
import { defineAction } from '@nexcore/core';
import {
  computeAvailableToSell,
  rebuildItemCostProjection,
  type ItemBalanceEntry,
} from '../costing-engine.js';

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
  return val;
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  return val;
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

function optionalBoolBit(obj: Record<string, unknown>, field: string, defaultBit: 0 | 1): 0 | 1 {
  const raw = obj[field];
  if (raw === undefined || raw === null) return defaultBit;
  if (raw === true || raw === 1 || raw === '1' || raw === 'true') return 1;
  if (raw === false || raw === 0 || raw === '0' || raw === 'false') return 0;
  throw new Error(`${field} must be boolean or 0/1`);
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

function resolveBranchForWarehouse(
  db: Parameters<typeof computeAvailableToSell>[0],
  warehouseId: string,
): string {
  const wh = db
    .prepare('SELECT branch_id FROM warehouses WHERE id = ?')
    .get(warehouseId) as { branch_id: string } | undefined;
  if (!wh) {
    throw new Error(`Warehouse not found: ${warehouseId}`);
  }
  return wh.branch_id;
}

// 19. inventory.supplier.create
export interface SupplierCreateInput {
  id?: string;
  name: string;
  phone?: string;
  tax_id?: string;
  payment_terms?: string;
}

export interface SupplierCreateOutput {
  id: string;
  name: string;
  phone: string | null;
  tax_id: string | null;
  created_at: string;
}

export const inventorySupplierCreateAction = defineAction<SupplierCreateInput, SupplierCreateOutput>({
  name: 'inventory.supplier.create',
  module: 'inventory',
  permissionCode: 'inventory.supplier.manage',
  description: 'Creates a supplier master record.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'suppliers',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.supplier.create');
    return {
      id: optionalString(obj, 'id'),
      name: requireString(obj, 'name', 'inventory.supplier.create'),
      phone: optionalString(obj, 'phone'),
      tax_id: optionalString(obj, 'tax_id'),
      payment_terms: optionalString(obj, 'payment_terms'),
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    const id = input.id ?? `sup_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO suppliers (id, name, phone, tax_id, payment_terms, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(id, input.name, input.phone ?? null, input.tax_id ?? null, input.payment_terms ?? null, createdAt);
    return {
      id,
      name: input.name,
      phone: input.phone ?? null,
      tax_id: input.tax_id ?? null,
      created_at: createdAt,
    };
  },
});

// 20. inventory.item.create
export interface ItemCreateInput {
  id?: string;
  sku: string;
  barcode?: string;
  name: string;
  category_id: string;
  item_type: 'raw_ingredient' | 'recipe_item' | 'ready_item';
  base_unit: 'gram' | 'ml' | 'piece';
  purchase_unit_name: string;
  conversion_to_base: number;
  avg_cost_milli_piasters: number;
  sale_price_piasters: number;
  reorder_level_base_units: number;
  prep_station: 'bar' | 'kitchen' | 'none';
  vat_applicable: 0 | 1;
  auto_86_on_zero_stock: 0 | 1;
}

export interface ItemCreateOutput {
  id: string;
  sku: string;
  name: string;
  item_type: string;
  base_unit: string;
  conversion_to_base: number;
  avg_cost_milli_piasters: number;
  created_at: string;
}

export const inventoryItemCreateAction = defineAction<ItemCreateInput, ItemCreateOutput>({
  name: 'inventory.item.create',
  module: 'inventory',
  permissionCode: 'inventory.item.manage',
  description: 'Creates a raw ingredient, recipe item, or ready-to-sell menu item.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'items',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.item.create');
    const itemType = requireString(obj, 'item_type', 'inventory.item.create');
    if (itemType !== 'raw_ingredient' && itemType !== 'recipe_item' && itemType !== 'ready_item') {
      throw new Error('item_type must be raw_ingredient, recipe_item, or ready_item');
    }
    const baseUnit = requireString(obj, 'base_unit', 'inventory.item.create');
    if (baseUnit !== 'gram' && baseUnit !== 'ml' && baseUnit !== 'piece') {
      throw new Error('base_unit must be gram, ml, or piece');
    }
    const prepStation = optionalString(obj, 'prep_station') ?? 'none';
    if (prepStation !== 'bar' && prepStation !== 'kitchen' && prepStation !== 'none') {
      throw new Error('prep_station must be bar, kitchen, or none');
    }
    const conversion = optionalInt(obj, 'conversion_to_base') ?? 1;
    if (conversion < 1) {
      throw new Error('conversion_to_base must be >= 1');
    }
    return {
      id: optionalString(obj, 'id'),
      sku: requireString(obj, 'sku', 'inventory.item.create'),
      barcode: optionalString(obj, 'barcode'),
      name: requireString(obj, 'name', 'inventory.item.create'),
      category_id: optionalString(obj, 'category_id') ?? 'cat_default',
      item_type: itemType,
      base_unit: baseUnit,
      purchase_unit_name: optionalString(obj, 'purchase_unit_name') ?? baseUnit,
      conversion_to_base: conversion,
      avg_cost_milli_piasters: optionalInt(obj, 'avg_cost_milli_piasters') ?? 0,
      sale_price_piasters: optionalInt(obj, 'sale_price_piasters') ?? 0,
      reorder_level_base_units: optionalInt(obj, 'reorder_level_base_units') ?? 0,
      prep_station: prepStation,
      vat_applicable: optionalBoolBit(obj, 'vat_applicable', 1),
      auto_86_on_zero_stock: optionalBoolBit(obj, 'auto_86_on_zero_stock', 0),
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    const id = input.id ?? `itm_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO items (
          id, sku, barcode, name, category_id, item_type, base_unit,
          purchase_unit_name, conversion_to_base, avg_cost_milli_piasters,
          cost_remainder_milli_piasters, sale_price_piasters, reorder_level_base_units,
          prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        id,
        input.sku,
        input.barcode ?? null,
        input.name,
        input.category_id,
        input.item_type,
        input.base_unit,
        input.purchase_unit_name,
        input.conversion_to_base,
        input.avg_cost_milli_piasters,
        input.sale_price_piasters,
        input.reorder_level_base_units,
        input.prep_station,
        input.vat_applicable,
        input.auto_86_on_zero_stock,
        createdAt,
      );
    return {
      id,
      sku: input.sku,
      name: input.name,
      item_type: input.item_type,
      base_unit: input.base_unit,
      conversion_to_base: input.conversion_to_base,
      avg_cost_milli_piasters: input.avg_cost_milli_piasters,
      created_at: createdAt,
    };
  },
});

// 21. inventory.modifierGroup.create
export interface ModifierInputItem {
  id?: string;
  name: string;
  modifier_behavior: 'add' | 'free_note' | 'exclude';
  price_piasters: number;
  linked_ingredient_item_id?: string;
  linked_quantity_base_units: number;
}

export interface ModifierGroupCreateInput {
  id?: string;
  name: string;
  min_select: number;
  max_select: number;
  item_id?: string;
  modifiers: ModifierInputItem[];
}

export interface ModifierGroupCreateOutput {
  group_id: string;
  name: string;
  modifier_ids: string[];
}

export const inventoryModifierGroupCreateAction = defineAction<
  ModifierGroupCreateInput,
  ModifierGroupCreateOutput
>({
  name: 'inventory.modifierGroup.create',
  module: 'inventory',
  permissionCode: 'inventory.item.manage',
  description: 'Creates a modifier group with linked modifier options.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'modifier_groups',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.modifierGroup.create');
    const minSelect = requireInt(obj, 'min_select', 'inventory.modifierGroup.create');
    const maxSelect = requireInt(obj, 'max_select', 'inventory.modifierGroup.create');
    const rawMods = parseArrayInput(obj['modifiers'], 'modifiers', 'inventory.modifierGroup.create');
    const modifiers: ModifierInputItem[] = rawMods.map((entry, idx) => {
      const m = asRecord(entry, `inventory.modifierGroup.create.modifiers[${idx}]`);
      const behavior = requireString(m, 'modifier_behavior', 'modifier');
      if (behavior !== 'add' && behavior !== 'free_note' && behavior !== 'exclude') {
        throw new Error('modifier_behavior must be add, free_note, or exclude');
      }
      return {
        id: optionalString(m, 'id'),
        name: requireString(m, 'name', 'modifier'),
        modifier_behavior: behavior,
        price_piasters: optionalInt(m, 'price_piasters') ?? 0,
        linked_ingredient_item_id: optionalString(m, 'linked_ingredient_item_id'),
        linked_quantity_base_units: optionalInt(m, 'linked_quantity_base_units') ?? 0,
      };
    });
    return {
      id: optionalString(obj, 'id'),
      name: requireString(obj, 'name', 'inventory.modifierGroup.create'),
      min_select: minSelect,
      max_select: maxSelect,
      item_id: optionalString(obj, 'item_id'),
      modifiers,
    };
  },
  getEntityId: (_input, output) => output.group_id,
  handler: (ctx, input) => {
    const groupId = input.id ?? `modg_${crypto.randomUUID()}`;
    ctx.db
      .prepare('INSERT INTO modifier_groups (id, name, min_select, max_select) VALUES (?, ?, ?, ?)')
      .run(groupId, input.name, input.min_select, input.max_select);

    const modifierIds: string[] = [];
    for (const mod of input.modifiers) {
      const modId = mod.id ?? `mod_${crypto.randomUUID()}`;
      ctx.db
        .prepare(
          `INSERT INTO modifiers (
            id, group_id, name, modifier_behavior, price_piasters,
            linked_ingredient_item_id, linked_quantity_base_units
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          modId,
          groupId,
          mod.name,
          mod.modifier_behavior,
          mod.price_piasters,
          mod.linked_ingredient_item_id ?? null,
          mod.linked_quantity_base_units,
        );
      modifierIds.push(modId);
    }

    if (input.item_id) {
      ctx.db
        .prepare(
          'INSERT INTO item_modifier_groups (item_id, group_id, sort_order) VALUES (?, ?, 0)',
        )
        .run(input.item_id, groupId);
    }

    return { group_id: groupId, name: input.name, modifier_ids: modifierIds };
  },
});

// 22. inventory.recipe.set
export interface RecipeLineInput {
  ingredient_item_id: string;
  quantity_base_units: number;
  yield_factor_bps: number;
  modifier_id?: string;
}

export interface RecipeSetInput {
  id?: string;
  parent_item_id: string;
  variant_id?: string;
  variant_key: string;
  notes?: string;
  lines: RecipeLineInput[];
}

export interface RecipeSetOutput {
  recipe_id: string;
  parent_item_id: string;
  variant_key: string;
  line_count: number;
  updated_at: string;
}

export const inventoryRecipeSetAction = defineAction<RecipeSetInput, RecipeSetOutput>({
  name: 'inventory.recipe.set',
  module: 'inventory',
  permissionCode: 'inventory.recipe.manage',
  description: 'Creates a recipe for a menu item and variant_key enforcing UNIQUE(parent_item_id, variant_key).',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'recipes',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.recipe.set');
    const rawLines = parseArrayInput(obj['lines'], 'lines', 'inventory.recipe.set');
    if (rawLines.length === 0) {
      throw new Error('inventory.recipe.set.lines must contain at least one ingredient line');
    }
    const lines: RecipeLineInput[] = rawLines.map((entry, idx) => {
      const l = asRecord(entry, `inventory.recipe.set.lines[${idx}]`);
      return {
        ingredient_item_id: requireString(l, 'ingredient_item_id', 'recipe_line'),
        quantity_base_units: requireInt(l, 'quantity_base_units', 'recipe_line'),
        yield_factor_bps: optionalInt(l, 'yield_factor_bps') ?? 10000,
        modifier_id: optionalString(l, 'modifier_id'),
      };
    });
    return {
      id: optionalString(obj, 'id'),
      parent_item_id: requireString(obj, 'parent_item_id', 'inventory.recipe.set'),
      variant_id: optionalString(obj, 'variant_id'),
      variant_key: optionalString(obj, 'variant_key') ?? 'BASE',
      notes: optionalString(obj, 'notes'),
      lines,
    };
  },
  getEntityId: (_input, output) => output.recipe_id,
  handler: (ctx, input) => {
    const recipeId = input.id ?? `rec_${crypto.randomUUID()}`;
    const updatedAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO recipes (id, parent_item_id, variant_id, variant_key, notes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        recipeId,
        input.parent_item_id,
        input.variant_id ?? null,
        input.variant_key,
        input.notes ?? null,
        updatedAt,
      );

    for (const line of input.lines) {
      ctx.db
        .prepare(
          `INSERT INTO recipe_lines (
            id, recipe_id, parent_item_id, variant_id, modifier_id,
            ingredient_item_id, quantity_base_units, yield_factor_bps
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `recl_${crypto.randomUUID()}`,
          recipeId,
          input.parent_item_id,
          input.variant_id ?? null,
          line.modifier_id ?? null,
          line.ingredient_item_id,
          line.quantity_base_units,
          line.yield_factor_bps,
        );
    }

    return {
      recipe_id: recipeId,
      parent_item_id: input.parent_item_id,
      variant_key: input.variant_key,
      line_count: input.lines.length,
      updated_at: updatedAt,
    };
  },
});

// 23. inventory.stock.opening
export interface StockOpeningInput {
  warehouse_id: string;
  item_id: string;
  qty_base_units: number;
  unit_cost_milli_piasters: number;
}

export interface StockOpeningOutput {
  movement_id: string;
  warehouse_id: string;
  item_id: string;
  qty_base_units: number;
  unit_cost_milli_piasters: number;
  cost_piasters_total: number;
}

export const inventoryStockOpeningAction = defineAction<StockOpeningInput, StockOpeningOutput>({
  name: 'inventory.stock.opening',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description: 'Records an opening stock balance movement and updates avg_cost_milli_piasters.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'stock_movements',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.stock.opening');
    const qty = requireInt(obj, 'qty_base_units', 'inventory.stock.opening');
    if (qty <= 0) {
      throw new Error('qty_base_units must be > 0');
    }
    return {
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.stock.opening'),
      item_id: requireString(obj, 'item_id', 'inventory.stock.opening'),
      qty_base_units: qty,
      unit_cost_milli_piasters: requireInt(obj, 'unit_cost_milli_piasters', 'inventory.stock.opening'),
    };
  },
  getEntityId: (_input, output) => output.movement_id,
  buildOutboxEvent: (_input, output) => ({
    eventType: 'inventory.opening_recorded',
    aggregateType: 'stock_movements',
    aggregateId: output.movement_id,
    payload: {
      warehouse_id: output.warehouse_id,
      item_id: output.item_id,
      qty_base_units: output.qty_base_units,
      unit_cost_milli_piasters: output.unit_cost_milli_piasters,
      cost_piasters_total: output.cost_piasters_total,
    },
  }),
  handler: (ctx, input) => {
    const movementId = `mov_${crypto.randomUUID()}`;
    const totalMilli = input.qty_base_units * input.unit_cost_milli_piasters;
    const costPiastersTotal = Math.round(totalMilli / 1000);
    const remainderMilli = totalMilli - costPiastersTotal * 1000;
    const nowIso = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO stock_movements (
          id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
          unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
          cost_basis, reference_type, reference_id, void_of_movement_id,
          idempotency_key, actor_type, created_by, created_at
        ) VALUES (?, ?, ?, 'opening', ?, ?, ?, ?, 'manual', 'opening_balance', ?, NULL, ?, ?, ?, ?)`,
      )
      .run(
        movementId,
        input.warehouse_id,
        input.item_id,
        input.qty_base_units,
        input.unit_cost_milli_piasters,
        costPiastersTotal,
        remainderMilli,
        movementId,
        `open_${ctx.idempotencyKey}_${input.item_id}`,
        ctx.actorType,
        ctx.actorId,
        nowIso,
      );

    rebuildItemCostProjection(ctx.db, input.item_id, input.warehouse_id);

    return {
      movement_id: movementId,
      warehouse_id: input.warehouse_id,
      item_id: input.item_id,
      qty_base_units: input.qty_base_units,
      unit_cost_milli_piasters: input.unit_cost_milli_piasters,
      cost_piasters_total: costPiastersTotal,
    };
  },
});

// 24. inventory.stock.recordPurchase
export interface PurchaseLineInput {
  item_id: string;
  purchase_qty: number;
  quantity_base_units?: number;
  unit_cost_milli_piasters?: number;
  line_net_piasters: number;
  line_vat_piasters: number;
}

export interface RecordPurchaseInput {
  id?: string;
  branch_id?: string;
  warehouse_id: string;
  supplier_id: string;
  invoice_number: string;
  invoice_date: string;
  created_by: string;
  lines: PurchaseLineInput[];
}

export interface RecordPurchaseOutput {
  purchase_invoice_id: string;
  supplier_id: string;
  invoice_number: string;
  subtotal_piasters: number;
  vat_input_receivable_piasters: number;
  total_piasters: number;
  status: string;
}

export const inventoryRecordPurchaseAction = defineAction<
  RecordPurchaseInput,
  RecordPurchaseOutput
>({
  name: 'inventory.stock.recordPurchase',
  module: 'inventory',
  permissionCode: 'inventory.purchase.record',
  description:
    'Records a supplier purchase invoice with separated vat_input_receivable, rejects duplicate (supplier_id, invoice_number), and updates stock & weighted average cost.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'purchase_invoices',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.stock.recordPurchase');
    const rawLines = parseArrayInput(obj['lines'], 'lines', 'inventory.stock.recordPurchase');
    if (rawLines.length === 0) {
      throw new Error('inventory.stock.recordPurchase.lines must not be empty');
    }
    const lines: PurchaseLineInput[] = rawLines.map((entry, idx) => {
      const l = asRecord(entry, `purchase_line[${idx}]`);
      return {
        item_id: requireString(l, 'item_id', 'purchase_line'),
        purchase_qty: requireInt(l, 'purchase_qty', 'purchase_line'),
        quantity_base_units: optionalInt(l, 'quantity_base_units'),
        unit_cost_milli_piasters: optionalInt(l, 'unit_cost_milli_piasters'),
        line_net_piasters: requireInt(l, 'line_net_piasters', 'purchase_line'),
        line_vat_piasters: optionalInt(l, 'line_vat_piasters') ?? 0,
      };
    });
    return {
      id: optionalString(obj, 'id'),
      branch_id: optionalString(obj, 'branch_id'),
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.stock.recordPurchase'),
      supplier_id: requireString(obj, 'supplier_id', 'inventory.stock.recordPurchase'),
      invoice_number: requireString(obj, 'invoice_number', 'inventory.stock.recordPurchase'),
      invoice_date: optionalString(obj, 'invoice_date') ?? new Date().toISOString().slice(0, 10),
      created_by: optionalString(obj, 'created_by') ?? 'user_owner_default',
      lines,
    };
  },
  getEntityId: (_input, output) => output.purchase_invoice_id,
  buildOutboxEvent: (_input, output) => ({
    eventType: 'inventory.purchase_recorded',
    aggregateType: 'purchase_invoices',
    aggregateId: output.purchase_invoice_id,
    payload: {
      purchase_invoice_id: output.purchase_invoice_id,
      supplier_id: output.supplier_id,
      subtotal_piasters: output.subtotal_piasters,
      vat_input_receivable_piasters: output.vat_input_receivable_piasters,
      total_piasters: output.total_piasters,
    },
  }),
  handler: (ctx, input) => {
    const existingDup = ctx.db
      .prepare(
        'SELECT id, invoice_number, invoice_date FROM purchase_invoices WHERE supplier_id = ? AND invoice_number = ?',
      )
      .get(input.supplier_id, input.invoice_number) as
      | { id: string; invoice_number: string; invoice_date: string }
      | undefined;

    if (existingDup) {
      throw new Error(
        `duplicate_invoice: invoice ${existingDup.invoice_number} already recorded on ${existingDup.invoice_date} (id=${existingDup.id})`,
      );
    }

    const branchId = input.branch_id ?? resolveBranchForWarehouse(ctx.db, input.warehouse_id);
    const invoiceId = input.id ?? `pinv_${crypto.randomUUID()}`;
    const createdBy = ctx.actorId ?? input.created_by;
    const nowIso = new Date().toISOString();

    let subtotalPiasters = 0;
    let vatPiasters = 0;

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

    for (const line of input.lines) {
      const itemRow = ctx.db
        .prepare('SELECT id, conversion_to_base FROM items WHERE id = ?')
        .get(line.item_id) as { id: string; conversion_to_base: number } | undefined;
      if (!itemRow) {
        throw new Error(`Item not found: ${line.item_id}`);
      }
      const qtyBase = line.quantity_base_units ?? line.purchase_qty * itemRow.conversion_to_base;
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

    const totalPiasters = subtotalPiasters + vatPiasters;

    ctx.db
      .prepare(
        `INSERT INTO purchase_invoices (
          id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
          subtotal_piasters, vat_piasters, total_piasters, paid_amount_piasters,
          status, journal_entry_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'posted', NULL, ?, ?, ?)`,
      )
      .run(
        invoiceId,
        branchId,
        input.warehouse_id,
        input.supplier_id,
        input.invoice_number,
        input.invoice_date,
        subtotalPiasters,
        vatPiasters,
        totalPiasters,
        `pinv_${ctx.idempotencyKey}`,
        createdBy,
        nowIso,
      );

    for (let i = 0; i < resolvedLines.length; i += 1) {
      const rl = resolvedLines[i];
      if (!rl) continue;

      ctx.db
        .prepare(
          `INSERT INTO purchase_invoice_lines (
            id, purchase_invoice_id, item_id, purchase_qty, quantity_base_units,
            unit_cost_milli_piasters, line_net_piasters, line_vat_piasters, line_total_piasters
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `pil_${crypto.randomUUID()}`,
          invoiceId,
          rl.itemId,
          rl.purchaseQty,
          rl.qtyBaseUnits,
          rl.unitCostMilli,
          rl.lineNet,
          rl.lineVat,
          rl.lineTotal,
        );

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
          `mov_${crypto.randomUUID()}`,
          input.warehouse_id,
          rl.itemId,
          rl.qtyBaseUnits,
          rl.unitCostMilli,
          rl.lineNet,
          invoiceId,
          `purch_mov_${ctx.idempotencyKey}_${i}`,
          ctx.actorType,
          ctx.actorType === 'user' ? createdBy : ctx.actorId,
          nowIso,
        );

      rebuildItemCostProjection(ctx.db, rl.itemId, input.warehouse_id);
    }

    return {
      purchase_invoice_id: invoiceId,
      supplier_id: input.supplier_id,
      invoice_number: input.invoice_number,
      subtotal_piasters: subtotalPiasters,
      vat_input_receivable_piasters: vatPiasters,
      total_piasters: totalPiasters,
      status: 'posted',
    };
  },
});

// 25. inventory.purchase.reverse
export interface PurchaseReverseInput {
  purchase_invoice_id: string;
  reason: string;
  approved_by_user_id: string;
}

export interface PurchaseReverseOutput {
  purchase_invoice_id: string;
  status: 'reversed';
  reversed_movement_ids: string[];
}

export const inventoryPurchaseReverseAction = defineAction<
  PurchaseReverseInput,
  PurchaseReverseOutput
>({
  name: 'inventory.purchase.reverse',
  module: 'inventory',
  permissionCode: 'inventory.purchase.reverse',
  description: 'Reverses a purchase invoice and posts compensating stock movements.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'purchase_invoices',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.purchase.reverse');
    return {
      purchase_invoice_id: requireString(obj, 'purchase_invoice_id', 'inventory.purchase.reverse'),
      reason: requireString(obj, 'reason', 'inventory.purchase.reverse'),
      approved_by_user_id: requireString(obj, 'approved_by_user_id', 'inventory.purchase.reverse'),
    };
  },
  getEntityId: (input) => input.purchase_invoice_id,
  buildOutboxEvent: (input, output) => ({
    eventType: 'inventory.purchase_reversed',
    aggregateType: 'purchase_invoices',
    aggregateId: input.purchase_invoice_id,
    payload: {
      purchase_invoice_id: input.purchase_invoice_id,
      reason: input.reason,
      reversed_movement_ids: output.reversed_movement_ids,
    },
  }),
  handler: (ctx, input) => {
    const approver = ctx.db
      .prepare(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1 AND r.code IN ('owner', 'manager')`,
      )
      .get(input.approved_by_user_id) as { id: string } | undefined;
    if (!approver) {
      throw new Error('RBAC_DENIED: purchase reversal requires active manager or owner approval');
    }

    const inv = ctx.db
      .prepare('SELECT id, warehouse_id, status FROM purchase_invoices WHERE id = ?')
      .get(input.purchase_invoice_id) as
      | { id: string; warehouse_id: string; status: string }
      | undefined;
    if (!inv) {
      throw new Error(`Purchase invoice not found: ${input.purchase_invoice_id}`);
    }
    if (inv.status === 'reversed') {
      throw new Error(`Purchase invoice already reversed: ${input.purchase_invoice_id}`);
    }

    ctx.db
      .prepare("UPDATE purchase_invoices SET status = 'reversed' WHERE id = ?")
      .run(input.purchase_invoice_id);

    const origMovements = ctx.db
      .prepare(
        `SELECT id, item_id, quantity_delta_base_units, unit_cost_milli_piasters, cost_piasters_total
         FROM stock_movements
         WHERE reference_type = 'purchase_invoice' AND reference_id = ?`,
      )
      .all(input.purchase_invoice_id) as Array<{
      id: string;
      item_id: string;
      quantity_delta_base_units: number;
      unit_cost_milli_piasters: number;
      cost_piasters_total: number;
    }>;

    const nowIso = new Date().toISOString();
    const reversedIds: string[] = [];

    for (let i = 0; i < origMovements.length; i += 1) {
      const mv = origMovements[i];
      if (!mv) continue;
      const revId = `mov_${crypto.randomUUID()}`;
      ctx.db
        .prepare(
          `INSERT INTO stock_movements (
            id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
            unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
            cost_basis, reference_type, reference_id, void_of_movement_id,
            idempotency_key, actor_type, created_by, created_at
          ) VALUES (?, ?, ?, 'reconciliation_adjustment', ?, ?, ?, 0, 'manual', 'purchase_reversal', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          revId,
          inv.warehouse_id,
          mv.item_id,
          -mv.quantity_delta_base_units,
          mv.unit_cost_milli_piasters,
          mv.cost_piasters_total,
          input.purchase_invoice_id,
          mv.id,
          `rev_${ctx.idempotencyKey}_${i}`,
          ctx.actorType,
          ctx.actorId,
          nowIso,
        );
      reversedIds.push(revId);
      rebuildItemCostProjection(ctx.db, mv.item_id, inv.warehouse_id);
    }

    return {
      purchase_invoice_id: input.purchase_invoice_id,
      status: 'reversed',
      reversed_movement_ids: reversedIds,
    };
  },
});

// 26. inventory.purchase.settle
export interface PurchaseSettleInput {
  purchase_invoice_id: string;
  amount_piasters: number;
  paid_from_account_role: 'cash_drawer' | 'main_safe' | 'instapay' | 'mobile_wallet' | 'bank_card_pos';
}

export interface PurchaseSettleOutput {
  purchase_invoice_id: string;
  supplier_id: string;
  paid_amount_piasters: number;
  remaining_payable_piasters: number;
  status: 'partially_paid' | 'paid';
  paid_from_account_role: string;
}

export const inventoryPurchaseSettleAction = defineAction<
  PurchaseSettleInput,
  PurchaseSettleOutput
>({
  name: 'inventory.purchase.settle',
  module: 'inventory',
  permissionCode: 'inventory.purchase.settle',
  description: 'Settles full or partial supplier invoice payable balance.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'purchase_invoices',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.purchase.settle');
    const amount = requireInt(obj, 'amount_piasters', 'inventory.purchase.settle');
    if (amount <= 0) {
      throw new Error('amount_piasters must be > 0');
    }
    const role = requireString(obj, 'paid_from_account_role', 'inventory.purchase.settle');
    if (
      role !== 'cash_drawer' &&
      role !== 'main_safe' &&
      role !== 'instapay' &&
      role !== 'mobile_wallet' &&
      role !== 'bank_card_pos'
    ) {
      throw new Error(`Invalid paid_from_account_role: ${role}`);
    }
    return {
      purchase_invoice_id: requireString(obj, 'purchase_invoice_id', 'inventory.purchase.settle'),
      amount_piasters: amount,
      paid_from_account_role: role,
    };
  },
  getEntityId: (input) => input.purchase_invoice_id,
  buildOutboxEvent: (_input, output) => ({
    eventType: 'inventory.supplier_paid',
    aggregateType: 'purchase_invoices',
    aggregateId: output.purchase_invoice_id,
    payload: {
      purchase_invoice_id: output.purchase_invoice_id,
      supplier_id: output.supplier_id,
      paid_amount_piasters: output.paid_amount_piasters,
      remaining_payable_piasters: output.remaining_payable_piasters,
      paid_from_account_role: output.paid_from_account_role,
    },
  }),
  handler: (ctx, input) => {
    const inv = ctx.db
      .prepare(
        `SELECT id, supplier_id, total_piasters, paid_amount_piasters, status
         FROM purchase_invoices
         WHERE id = ?`,
      )
      .get(input.purchase_invoice_id) as
      | {
          id: string;
          supplier_id: string;
          total_piasters: number;
          paid_amount_piasters: number;
          status: string;
        }
      | undefined;

    if (!inv) {
      throw new Error(`Purchase invoice not found: ${input.purchase_invoice_id}`);
    }
    if (inv.status === 'reversed') {
      throw new Error('Cannot settle a reversed purchase invoice');
    }

    const nextPaid = inv.paid_amount_piasters + input.amount_piasters;
    if (nextPaid > inv.total_piasters) {
      throw new Error(
        `Settlement amount (${input.amount_piasters}) exceeds remaining supplier payable (${inv.total_piasters - inv.paid_amount_piasters})`,
      );
    }

    const nextStatus: 'partially_paid' | 'paid' =
      nextPaid === inv.total_piasters ? 'paid' : 'partially_paid';

    ctx.db
      .prepare('UPDATE purchase_invoices SET paid_amount_piasters = ?, status = ? WHERE id = ?')
      .run(nextPaid, nextStatus, inv.id);

    return {
      purchase_invoice_id: inv.id,
      supplier_id: inv.supplier_id,
      paid_amount_piasters: nextPaid,
      remaining_payable_piasters: inv.total_piasters - nextPaid,
      status: nextStatus,
      paid_from_account_role: input.paid_from_account_role,
    };
  },
});

// 27. inventory.stock.recordWaste
export interface RecordWasteInput {
  warehouse_id: string;
  item_id: string;
  qty_base_units: number;
  reason: string;
}

export interface RecordWasteOutput {
  movement_id: string;
  warehouse_id: string;
  item_id: string;
  qty_base_units: number;
  cost_piasters_total: number;
}

export const inventoryRecordWasteAction = defineAction<RecordWasteInput, RecordWasteOutput>({
  name: 'inventory.stock.recordWaste',
  module: 'inventory',
  permissionCode: 'inventory.waste.record',
  description: 'Records inventory spoilage or waste in stock_movements.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'stock_movements',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.stock.recordWaste');
    const qty = requireInt(obj, 'qty_base_units', 'inventory.stock.recordWaste');
    if (qty <= 0) {
      throw new Error('qty_base_units must be > 0');
    }
    return {
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.stock.recordWaste'),
      item_id: requireString(obj, 'item_id', 'inventory.stock.recordWaste'),
      qty_base_units: qty,
      reason: requireString(obj, 'reason', 'inventory.stock.recordWaste'),
    };
  },
  getEntityId: (_input, output) => output.movement_id,
  buildOutboxEvent: (input, output) => ({
    eventType: 'inventory.waste_recorded',
    aggregateType: 'stock_movements',
    aggregateId: output.movement_id,
    payload: {
      warehouse_id: output.warehouse_id,
      item_id: output.item_id,
      qty_base_units: output.qty_base_units,
      cost_piasters_total: output.cost_piasters_total,
      reason: input.reason,
    },
  }),
  handler: (ctx, input) => {
    const item = ctx.db
      .prepare('SELECT avg_cost_milli_piasters FROM items WHERE id = ?')
      .get(input.item_id) as { avg_cost_milli_piasters: number } | undefined;
    if (!item) {
      throw new Error(`Item not found: ${input.item_id}`);
    }

    const movementId = `mov_${crypto.randomUUID()}`;
    const totalMilli = input.qty_base_units * item.avg_cost_milli_piasters;
    const costPiasters = Math.round(totalMilli / 1000);
    const nowIso = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO stock_movements (
          id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
          unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
          cost_basis, reference_type, reference_id, void_of_movement_id,
          idempotency_key, actor_type, created_by, created_at
        ) VALUES (?, ?, ?, 'waste', ?, ?, ?, 0, 'avg_cost', 'waste', ?, NULL, ?, ?, ?, ?)`,
      )
      .run(
        movementId,
        input.warehouse_id,
        input.item_id,
        -input.qty_base_units,
        item.avg_cost_milli_piasters,
        costPiasters,
        movementId,
        `waste_${ctx.idempotencyKey}`,
        ctx.actorType,
        ctx.actorId,
        nowIso,
      );

    return {
      movement_id: movementId,
      warehouse_id: input.warehouse_id,
      item_id: input.item_id,
      qty_base_units: input.qty_base_units,
      cost_piasters_total: costPiasters,
    };
  },
});

// 28. inventory.stock.reconcile
export interface CountedLineInput {
  item_id: string;
  counted_qty_base_units: number;
}

export interface StockReconcileInput {
  warehouse_id: string;
  counted_lines: CountedLineInput[];
  approved_by_user_id: string;
  counted_by?: string;
  as_of_date?: string;
}

export interface ReconciledItemSummary {
  item_id: string;
  system_qty_base_units: number;
  counted_qty_base_units: number;
  variance_qty_base_units: number;
  variance_cost_piasters: number;
  rebuilt_avg_cost_milli_piasters: number;
  valuation_id: string;
}

export interface StockReconcileOutput {
  stock_count_id: string;
  warehouse_id: string;
  reconciled_at: string;
  items: ReconciledItemSummary[];
}

export const inventoryStockReconcileAction = defineAction<
  StockReconcileInput,
  StockReconcileOutput
>({
  name: 'inventory.stock.reconcile',
  module: 'inventory',
  permissionCode: 'inventory.stock.reconcile',
  description:
    'Reconciles physical counts, rebuilds avg_cost_milli_piasters projection from stock_movements, and writes stock_valuations snapshots.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'stock_counts',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.stock.reconcile');
    const rawLines = parseArrayInput(obj['counted_lines'], 'counted_lines', 'inventory.stock.reconcile');
    if (rawLines.length === 0) {
      throw new Error('inventory.stock.reconcile.counted_lines must not be empty');
    }
    const countedLines: CountedLineInput[] = rawLines.map((entry, idx) => {
      const l = asRecord(entry, `counted_line[${idx}]`);
      return {
        item_id: requireString(l, 'item_id', 'counted_line'),
        counted_qty_base_units: requireInt(l, 'counted_qty_base_units', 'counted_line'),
      };
    });
    return {
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.stock.reconcile'),
      counted_lines: countedLines,
      approved_by_user_id: requireString(obj, 'approved_by_user_id', 'inventory.stock.reconcile'),
      counted_by: optionalString(obj, 'counted_by'),
      as_of_date: optionalString(obj, 'as_of_date'),
    };
  },
  getEntityId: (_input, output) => output.stock_count_id,
  buildOutboxEvent: (_input, output) => ({
    eventType: 'inventory.stock_reconciled',
    aggregateType: 'stock_counts',
    aggregateId: output.stock_count_id,
    payload: {
      stock_count_id: output.stock_count_id,
      warehouse_id: output.warehouse_id,
      items: output.items,
    },
  }),
  handler: (ctx, input) => {
    const approver = ctx.db
      .prepare(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1 AND r.code IN ('owner', 'manager', 'accountant')`,
      )
      .get(input.approved_by_user_id) as { id: string } | undefined;
    if (!approver) {
      throw new Error('RBAC_DENIED: stock reconciliation requires active manager, owner, or accountant approval');
    }

    const stockCountId = `cnt_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const asOfDate = input.as_of_date ?? nowIso.slice(0, 10);
    const countedBy = input.counted_by ?? ctx.actorId ?? input.approved_by_user_id;

    ctx.db
      .prepare(
        `INSERT INTO stock_counts (
          id, warehouse_id, status, counted_by, approved_by, journal_entry_id,
          idempotency_key, created_at, reconciled_at
        ) VALUES (?, ?, 'reconciled', ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        stockCountId,
        input.warehouse_id,
        countedBy,
        input.approved_by_user_id,
        `cnt_${ctx.idempotencyKey}`,
        nowIso,
        nowIso,
      );

    const summaries: ReconciledItemSummary[] = [];

    for (let i = 0; i < input.counted_lines.length; i += 1) {
      const line = input.counted_lines[i];
      if (!line) continue;

      const projectionBefore = rebuildItemCostProjection(ctx.db, line.item_id, input.warehouse_id);
      const systemQty = projectionBefore.qtyBaseUnits;
      const varianceQty = line.counted_qty_base_units - systemQty;
      const avgCostMilli = projectionBefore.avgCostMilliPiasters;
      const varianceCostPiasters = Math.round((varianceQty * avgCostMilli) / 1000);

      ctx.db
        .prepare(
          `INSERT INTO stock_count_lines (
            id, stock_count_id, item_id, system_qty_base_units, counted_qty_base_units,
            variance_qty_base_units, variance_cost_piasters
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `cntl_${crypto.randomUUID()}`,
          stockCountId,
          line.item_id,
          systemQty,
          line.counted_qty_base_units,
          varianceQty,
          varianceCostPiasters,
        );

      if (varianceQty !== 0) {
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
            `mov_${crypto.randomUUID()}`,
            input.warehouse_id,
            line.item_id,
            varianceQty,
            avgCostMilli,
            Math.abs(varianceCostPiasters),
            stockCountId,
            `rec_${ctx.idempotencyKey}_${i}`,
            ctx.actorType,
            ctx.actorId,
            nowIso,
          );
      }

      const projectionAfter = rebuildItemCostProjection(ctx.db, line.item_id, input.warehouse_id);
      const valuationId = `val_${crypto.randomUUID()}`;

      ctx.db
        .prepare(
          `INSERT INTO stock_valuations (
            id, warehouse_id, item_id, as_of_date, qty_base_units,
            avg_cost_milli_piasters, total_valuation_piasters, reason, journal_entry_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reconciliation', NULL, ?)`,
        )
        .run(
          valuationId,
          input.warehouse_id,
          line.item_id,
          asOfDate,
          projectionAfter.qtyBaseUnits,
          projectionAfter.avgCostMilliPiasters,
          projectionAfter.totalValuationPiasters,
          nowIso,
        );

      summaries.push({
        item_id: line.item_id,
        system_qty_base_units: systemQty,
        counted_qty_base_units: line.counted_qty_base_units,
        variance_qty_base_units: varianceQty,
        variance_cost_piasters: varianceCostPiasters,
        rebuilt_avg_cost_milli_piasters: projectionAfter.avgCostMilliPiasters,
        valuation_id: valuationId,
      });
    }

    return {
      stock_count_id: stockCountId,
      warehouse_id: input.warehouse_id,
      reconciled_at: nowIso,
      items: summaries,
    };
  },
});

// 29. inventory.item.setAvailability
export interface SetAvailabilityInput {
  item_id: string;
  branch_id: string;
  is_available: 0 | 1;
  reason: 'sold_out' | 'manual_86' | 'restored';
  approved_by_user_id?: string;
}

export interface SetAvailabilityOutput {
  item_id: string;
  branch_id: string;
  is_available: 0 | 1;
  reason: string;
  previous_reason: string | null;
  log_id: string;
  updated_at: string;
}

export const inventorySetAvailabilityAction = defineAction<
  SetAvailabilityInput,
  SetAvailabilityOutput
>({
  name: 'inventory.item.setAvailability',
  module: 'inventory',
  permissionCode: 'inventory.availability.set',
  description:
    'Updates item availability (86 / restored) protected by SQLite manager-approval triggers and appends to item_availability_log.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'item_availability',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.item.setAvailability');
    const reason = requireString(obj, 'reason', 'inventory.item.setAvailability');
    if (reason !== 'sold_out' && reason !== 'manual_86' && reason !== 'restored') {
      throw new Error('reason must be sold_out, manual_86, or restored');
    }
    const isAvailable = optionalBoolBit(obj, 'is_available', reason === 'restored' ? 1 : 0);
    return {
      item_id: requireString(obj, 'item_id', 'inventory.item.setAvailability'),
      branch_id: requireString(obj, 'branch_id', 'inventory.item.setAvailability'),
      is_available: isAvailable,
      reason,
      approved_by_user_id: optionalString(obj, 'approved_by_user_id'),
    };
  },
  getEntityId: (input) => `${input.branch_id}:${input.item_id}`,
  buildOutboxEvent: (_input, output) => ({
    eventType: 'inventory.availability_changed',
    aggregateType: 'item_availability',
    aggregateId: `${output.branch_id}:${output.item_id}`,
    payload: {
      item_id: output.item_id,
      branch_id: output.branch_id,
      is_available: output.is_available,
      reason: output.reason,
      previous_reason: output.previous_reason,
    },
  }),
  handler: (ctx, input) => {
    const prev = ctx.db
      .prepare('SELECT reason FROM item_availability WHERE item_id = ? AND branch_id = ?')
      .get(input.item_id, input.branch_id) as { reason: string | null } | undefined;

    const nowIso = new Date().toISOString();
    const availId = `avail_${crypto.randomUUID()}`;
    const logId = `avlog_${crypto.randomUUID()}`;

    // Database CHECK + triggers trg_manual_86_requires_approval_insert / _update
    // enforce manager/owner role directly at SQLite layer.
    ctx.db
      .prepare(
        `INSERT INTO item_availability (
          id, item_id, branch_id, is_available, reason, actor_type,
          updated_by, approved_by_user_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(item_id, branch_id) DO UPDATE SET
          is_available = excluded.is_available,
          reason = excluded.reason,
          actor_type = excluded.actor_type,
          updated_by = excluded.updated_by,
          approved_by_user_id = excluded.approved_by_user_id,
          updated_at = excluded.updated_at`,
      )
      .run(
        availId,
        input.item_id,
        input.branch_id,
        input.is_available,
        input.reason,
        ctx.actorType,
        ctx.actorId,
        input.approved_by_user_id ?? null,
        nowIso,
      );

    ctx.db
      .prepare(
        `INSERT INTO item_availability_log (
          id, item_id, branch_id, reason, previous_reason, actor_type,
          approved_by_user_id, changed_by, changed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        logId,
        input.item_id,
        input.branch_id,
        input.reason,
        prev?.reason ?? null,
        ctx.actorType,
        input.approved_by_user_id ?? null,
        ctx.actorId,
        nowIso,
      );

    return {
      item_id: input.item_id,
      branch_id: input.branch_id,
      is_available: input.is_available,
      reason: input.reason,
      previous_reason: prev?.reason ?? null,
      log_id: logId,
      updated_at: nowIso,
    };
  },
});

// 30. inventory.stock.getBalances
export interface StockBalancesInput {
  warehouse_id: string;
  branch_id?: string;
}

export interface StockBalancesOutput {
  warehouse_id: string;
  branch_id: string;
  items: ItemBalanceEntry[];
}

export const inventoryGetBalancesAction = defineAction<StockBalancesInput, StockBalancesOutput>({
  name: 'inventory.stock.getBalances',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  description: 'Returns live on-hand, reserved, and available_to_sell balances for a warehouse.',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'stock_movements',
  validate: (raw) => {
    const obj = asRecord(raw, 'inventory.stock.getBalances');
    return {
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.stock.getBalances'),
      branch_id: optionalString(obj, 'branch_id'),
    };
  },
  getEntityId: (input) => input.warehouse_id,
  handler: (ctx, input) => {
    const branchId = input.branch_id ?? resolveBranchForWarehouse(ctx.db, input.warehouse_id);
    const items = computeAvailableToSell(ctx.db, input.warehouse_id, branchId);
    return {
      warehouse_id: input.warehouse_id,
      branch_id: branchId,
      items,
    };
  },
});
