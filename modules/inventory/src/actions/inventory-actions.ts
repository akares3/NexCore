import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defineAction } from '@nexcore/core';
import { ensureV26Schema, isV26SchemaApplied } from '@nexcore/database';
import {
  computeAvailableToSell,
  getWarehouseItemCost,
  rebuildItemCostProjection,
  type ItemBalanceEntry,
} from '../costing-engine.js';
import { assertWarehouseBelongsToBranch, canActorViewItemCost } from '../stock-parity.js';
import {
  assertInventoryPeriodOpen,
  postBalancedInventoryJournalEntry,
  resolveDefaultInventoryCostCenterId,
  validateInventoryCostCenterId,
  type InventoryJournalLineInput,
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
  entry_date?: string;
}

export interface StockOpeningOutput {
  movement_id: string;
  warehouse_id: string;
  item_id: string;
  qty_base_units: number;
  unit_cost_milli_piasters: number;
  cost_piasters_total: number;
  journal_entry_id: string | null;
}

export const inventoryStockOpeningAction = defineAction<StockOpeningInput, StockOpeningOutput>({
  name: 'inventory.stock.opening',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description: 'Records an opening stock balance movement, updates avg_cost_milli_piasters, and posts perpetual inventory GL (1210/3010).',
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
      entry_date: optionalString(obj, 'entry_date'),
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
      journal_entry_id: output.journal_entry_id,
    },
  }),
  handler: (ctx, input) => {
    const branchId = assertWarehouseBelongsToBranch(ctx.db, input.warehouse_id);
    const nowIso = new Date().toISOString();
    const entryDate = input.entry_date ?? nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, branchId, entryDate);

    const movementId = `mov_${crypto.randomUUID()}`;
    const totalMilli = input.qty_base_units * input.unit_cost_milli_piasters;
    const costPiastersTotal = Math.round(totalMilli / 1000);
    const remainderMilli = totalMilli - costPiastersTotal * 1000;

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

    let journalEntryId: string | null = null;
    if (costPiastersTotal > 0) {
      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId,
        entryDate,
        description: `Opening stock balance: ${input.item_id} (${input.qty_base_units} units)`,
        referenceType: 'opening_stock',
        referenceId: movementId,
        idempotencyKey: ctx.dryRun
          ? `dry_open_gl_${ctx.idempotencyKey}_${input.item_id}`
          : `open_gl_${ctx.idempotencyKey}_${input.item_id}`,
        createdBy: ctx.actorId,
        lines: [
          {
            system_role: 'inventory_asset',
            debit_piasters: costPiastersTotal,
            credit_piasters: 0,
            memo: `Opening stock asset (${input.warehouse_id} / ${input.item_id})`,
          },
          {
            system_role: 'owner_capital',
            debit_piasters: 0,
            credit_piasters: costPiastersTotal,
            memo: `Opening stock owner capital offset (${input.item_id})`,
          },
        ],
      });
      journalEntryId = je.journal_entry_id;
    }

    return {
      movement_id: movementId,
      warehouse_id: input.warehouse_id,
      item_id: input.item_id,
      qty_base_units: input.qty_base_units,
      unit_cost_milli_piasters: input.unit_cost_milli_piasters,
      cost_piasters_total: costPiastersTotal,
      journal_entry_id: journalEntryId,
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
  journal_entry_id: string | null;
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
      journal_entry_id: output.journal_entry_id,
      schema_version: 1,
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

    const branchId = assertWarehouseBelongsToBranch(ctx.db, input.warehouse_id, input.branch_id);
    assertInventoryPeriodOpen(ctx.db, branchId, input.invoice_date);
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

    let journalEntryId: string | null = null;
    if (totalPiasters > 0) {
      const jeLines: InventoryJournalLineInput[] = [];
      if (subtotalPiasters > 0) {
        jeLines.push({
          system_role: 'inventory_asset',
          debit_piasters: subtotalPiasters,
          credit_piasters: 0,
          memo: `إضافة مخزون مشتريات (${input.invoice_number})`,
        });
      }
      if (vatPiasters > 0) {
        jeLines.push({
          system_role: 'vat_input_receivable',
          debit_piasters: vatPiasters,
          credit_piasters: 0,
          memo: `ضريبة مدخلات مشتريات (${input.invoice_number})`,
        });
      }
      jeLines.push({
        system_role: 'supplier_payable',
        subledger_entity_type: 'supplier',
        subledger_entity_id: input.supplier_id,
        debit_piasters: 0,
        credit_piasters: totalPiasters,
        memo: `مستحق مورد فاتورة ${input.invoice_number}`,
      });

      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId,
        entryDate: input.invoice_date,
        description: `فاتورة مشتريات ${input.invoice_number}`,
        referenceType: 'purchase_invoice',
        referenceId: invoiceId,
        idempotencyKey: ctx.dryRun ? `dry_pinv_gl_${ctx.idempotencyKey}` : `pinv_gl:${invoiceId}`,
        createdBy,
        lines: jeLines,
      });
      journalEntryId = je.journal_entry_id;
      ctx.db
        .prepare('UPDATE purchase_invoices SET journal_entry_id = ? WHERE id = ?')
        .run(journalEntryId, invoiceId);
    }

    return {
      purchase_invoice_id: invoiceId,
      supplier_id: input.supplier_id,
      invoice_number: input.invoice_number,
      subtotal_piasters: subtotalPiasters,
      vat_input_receivable_piasters: vatPiasters,
      total_piasters: totalPiasters,
      status: 'posted',
      journal_entry_id: journalEntryId,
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
  journal_entry_id: string | null;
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

    const v26Applied = isV26SchemaApplied(ctx.db);
    const inv = v26Applied
      ? (ctx.db
          .prepare(
            `SELECT id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
                    subtotal_piasters, vat_piasters, total_piasters, paid_amount_piasters,
                    status, docstatus, journal_entry_id
             FROM purchase_invoices
             WHERE id = ?`,
          )
          .get(input.purchase_invoice_id) as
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
            }
          | undefined)
      : (ctx.db
          .prepare(
            `SELECT id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
                    subtotal_piasters, vat_piasters, total_piasters, paid_amount_piasters, status
             FROM purchase_invoices
             WHERE id = ?`,
          )
          .get(input.purchase_invoice_id) as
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
              docstatus?: number;
              journal_entry_id?: string | null;
            }
          | undefined);
    if (!inv) {
      throw new Error(`Purchase invoice not found: ${input.purchase_invoice_id}`);
    }
    if (v26Applied && inv.docstatus === 0) {
      throw new Error(`PURCHASE_INVOICE_NOT_SUBMITTED: cannot reverse draft invoice '${input.purchase_invoice_id}'`);
    }
    if (inv.status === 'reversed' || (v26Applied && inv.docstatus === 2)) {
      throw new Error(`Purchase invoice already reversed: ${input.purchase_invoice_id}`);
    }
    if (inv.paid_amount_piasters > 0) {
      throw new Error(
        `PURCHASE_ALREADY_PAID: cannot reverse paid purchase invoice '${input.purchase_invoice_id}'`,
      );
    }
    assertInventoryPeriodOpen(ctx.db, inv.branch_id, inv.invoice_date);
    assertInventoryPeriodOpen(ctx.db, inv.branch_id, new Date().toISOString().slice(0, 10));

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

    let journalEntryId: string | null = null;
    if (inv.total_piasters > 0) {
      const revJeLines: InventoryJournalLineInput[] = [
        {
          system_role: 'supplier_payable',
          subledger_entity_type: 'supplier',
          subledger_entity_id: inv.supplier_id,
          debit_piasters: inv.total_piasters,
          credit_piasters: 0,
          memo: `عكس ذمة مورد فاتورة ${inv.invoice_number}`,
        },
      ];
      if (inv.subtotal_piasters > 0) {
        revJeLines.push({
          system_role: 'inventory_asset',
          debit_piasters: 0,
          credit_piasters: inv.subtotal_piasters,
          memo: `عكس مخزون فاتورة مشتريات ${inv.invoice_number}`,
        });
      }
      if (inv.vat_piasters > 0) {
        revJeLines.push({
          system_role: 'vat_input_receivable',
          debit_piasters: 0,
          credit_piasters: inv.vat_piasters,
          memo: `عكس ضريبة مدخلات فاتورة ${inv.invoice_number}`,
        });
      }
      const revJe = postBalancedInventoryJournalEntry(ctx.db, {
        branchId: inv.branch_id,
        entryDate: nowIso.slice(0, 10),
        description: `عكس فاتورة مشتريات ${inv.invoice_number} (${input.reason})`,
        referenceType: 'purchase_reversal',
        referenceId: inv.id,
        reversalOfEntryId: inv.journal_entry_id ?? null,
        idempotencyKey: ctx.dryRun
          ? `dry_pinv_rev_gl_${ctx.idempotencyKey}`
          : `pinv_rev_gl:${inv.id}`,
        createdBy: input.approved_by_user_id,
        lines: revJeLines,
      });
      journalEntryId = revJe.journal_entry_id;
    }

    if (v26Applied) {
      ctx.db
        .prepare(
          `UPDATE purchase_invoices
           SET docstatus = 2,
               reversal_journal_entry_id = ?,
               cancel_reason = ?,
               cancelled_by = ?,
               cancelled_at = ?
           WHERE id = ?`,
        )
        .run(journalEntryId, input.reason, input.approved_by_user_id, nowIso, inv.id);
    }

    return {
      purchase_invoice_id: input.purchase_invoice_id,
      status: 'reversed',
      reversed_movement_ids: reversedIds,
      journal_entry_id: journalEntryId,
    };
  },
});

function generateNextSettlePaymentVoucherNumber(db: DatabaseSync, datePart: string): string {
  const ym = datePart.slice(0, 7).replace('-', '');
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM payment_entries')
    .get() as unknown as { cnt: number } | undefined;
  let seq = Number(countRow?.cnt ?? 0) + 1;
  let candidate = `PE-${ym}-${String(seq).padStart(6, '0')}`;
  while (
    db.prepare('SELECT 1 FROM payment_entries WHERE voucher_number = ?').get(candidate) !==
    undefined
  ) {
    seq += 1;
    candidate = `PE-${ym}-${String(seq).padStart(6, '0')}`;
  }
  return candidate;
}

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
  journal_entry_id: string;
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
      journal_entry_id: output.journal_entry_id,
      schema_version: 1,
    },
  }),
  handler: (ctx, input) => {
    const v26Applied = isV26SchemaApplied(ctx.db);
    const inv = v26Applied
      ? (ctx.db
          .prepare(
            `SELECT id, branch_id, supplier_id, invoice_number, total_piasters,
                    paid_amount_piasters, status, docstatus, cost_center_id
             FROM purchase_invoices
             WHERE id = ?`,
          )
          .get(input.purchase_invoice_id) as
          | {
              id: string;
              branch_id: string;
              supplier_id: string;
              invoice_number: string;
              total_piasters: number;
              paid_amount_piasters: number;
              status: string;
              docstatus: number;
              cost_center_id: string | null;
            }
          | undefined)
      : (ctx.db
          .prepare(
            `SELECT id, branch_id, supplier_id, invoice_number, total_piasters, paid_amount_piasters, status
             FROM purchase_invoices
             WHERE id = ?`,
          )
          .get(input.purchase_invoice_id) as
          | {
              id: string;
              branch_id: string;
              supplier_id: string;
              invoice_number: string;
              total_piasters: number;
              paid_amount_piasters: number;
              status: string;
              docstatus?: number;
              cost_center_id?: string | null;
            }
          | undefined);

    if (!inv) {
      throw new Error(`Purchase invoice not found: ${input.purchase_invoice_id}`);
    }
    if (v26Applied && inv.docstatus === 0) {
      throw new Error(`PURCHASE_INVOICE_NOT_SUBMITTED: cannot settle draft purchase invoice '${inv.id}'`);
    }
    if (inv.status === 'reversed' || (v26Applied && inv.docstatus === 2)) {
      throw new Error('Cannot settle a reversed purchase invoice');
    }

    const nowIso = new Date().toISOString();
    const settlementDate = nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, inv.branch_id, settlementDate);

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

    const costCenterId = v26Applied
      ? (inv.cost_center_id ?? resolveDefaultInventoryCostCenterId(ctx.db, inv.branch_id))
      : null;

    const je = postBalancedInventoryJournalEntry(ctx.db, {
      branchId: inv.branch_id,
      entryDate: settlementDate,
      description: `سداد فاتورة مشتريات ${inv.invoice_number}`,
      referenceType: 'purchase_settlement',
      referenceId: inv.id,
      idempotencyKey: `pinv_settle_gl_${ctx.idempotencyKey}`,
      createdBy: ctx.actorId,
      lines: [
        {
          system_role: 'supplier_payable',
          subledger_entity_type: 'supplier',
          subledger_entity_id: inv.supplier_id,
          cost_center_id: costCenterId,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `سداد مستحقات مورد فاتورة ${inv.invoice_number}`,
        },
        {
          system_role: input.paid_from_account_role,
          cost_center_id: costCenterId,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `صرف سداد مورد فاتورة ${inv.invoice_number}`,
        },
      ],
    });

    if (v26Applied) {
      const paymentEntryId = `pe_${crypto.randomUUID()}`;
      const voucherNumber = generateNextSettlePaymentVoucherNumber(ctx.db, settlementDate);
      ctx.db
        .prepare(
          `INSERT INTO payment_entries (
            id, voucher_number, branch_id, payment_type, party_type, party_id,
            payment_account_role, cost_center_id, posting_date,
            paid_amount_piasters, allocated_amount_piasters, unallocated_amount_piasters,
            docstatus, amended_from, journal_entry_id, reversal_journal_entry_id,
            notes, cancel_reason, cancelled_by, cancelled_at,
            idempotency_key, created_by, created_at, submitted_at
          ) VALUES (?, ?, ?, 'pay', 'supplier', ?, ?, ?, ?, ?, ?, 0, 1, NULL, ?, NULL, ?, NULL, NULL, NULL, ?, ?, ?, ?)`,
        )
        .run(
          paymentEntryId,
          voucherNumber,
          inv.branch_id,
          inv.supplier_id,
          input.paid_from_account_role,
          costCenterId,
          settlementDate,
          input.amount_piasters,
          input.amount_piasters,
          je.journal_entry_id,
          `سداد فاتورة مشتريات ${inv.invoice_number}`,
          `pe_pinv_settle:${ctx.idempotencyKey}`,
          ctx.actorId ?? 'user_owner_default',
          nowIso,
          nowIso,
        );

      ctx.db
        .prepare(
          `INSERT INTO payment_entry_references (
            id, payment_entry_id, reference_type, reference_id, allocated_piasters, created_at
          ) VALUES (?, ?, 'purchase_invoice', ?, ?, ?)`,
        )
        .run(
          `per_${crypto.randomUUID()}`,
          paymentEntryId,
          inv.id,
          input.amount_piasters,
          nowIso,
        );
    }

    return {
      purchase_invoice_id: inv.id,
      supplier_id: inv.supplier_id,
      paid_amount_piasters: nextPaid,
      remaining_payable_piasters: inv.total_piasters - nextPaid,
      status: nextStatus,
      paid_from_account_role: input.paid_from_account_role,
      journal_entry_id: je.journal_entry_id,
    };
  },
});

// 27. inventory.stock.recordWaste
export interface RecordWasteInput {
  warehouse_id: string;
  item_id: string;
  qty_base_units: number;
  reason: string;
  entry_date?: string;
}

export interface RecordWasteOutput {
  movement_id: string;
  warehouse_id: string;
  item_id: string;
  qty_base_units: number;
  cost_piasters_total: number;
  journal_entry_id: string | null;
}

export const inventoryRecordWasteAction = defineAction<RecordWasteInput, RecordWasteOutput>({
  name: 'inventory.stock.recordWaste',
  module: 'inventory',
  permissionCode: 'inventory.waste.record',
  description: 'Records inventory spoilage or waste in stock_movements and posts perpetual inventory GL (5020/1210).',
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
      entry_date: optionalString(obj, 'entry_date'),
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
      journal_entry_id: output.journal_entry_id,
      reason: input.reason,
    },
  }),
  handler: (ctx, input) => {
    const branchId = assertWarehouseBelongsToBranch(ctx.db, input.warehouse_id);
    const nowIso = new Date().toISOString();
    const entryDate = input.entry_date ?? nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, branchId, entryDate);

    const item = ctx.db
      .prepare('SELECT id FROM items WHERE id = ?')
      .get(input.item_id) as { id: string } | undefined;
    if (!item) {
      throw new Error(`Item not found: ${input.item_id}`);
    }

    const whCost = getWarehouseItemCost(ctx.db, input.warehouse_id, input.item_id);
    const unitCostMilli = Math.max(0, whCost.avgCostMilliPiasters);
    const movementId = `mov_${crypto.randomUUID()}`;
    const totalMilli = input.qty_base_units * unitCostMilli;
    const costPiasters = Math.round(totalMilli / 1000);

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
        unitCostMilli,
        costPiasters,
        movementId,
        `waste_${ctx.idempotencyKey}`,
        ctx.actorType,
        ctx.actorId,
        nowIso,
      );

    rebuildItemCostProjection(ctx.db, input.item_id, input.warehouse_id);

    let journalEntryId: string | null = null;
    if (costPiasters > 0) {
      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId,
        entryDate,
        description: `Inventory waste: ${input.item_id} (${input.qty_base_units} units) — ${input.reason}`,
        referenceType: 'waste',
        referenceId: movementId,
        idempotencyKey: ctx.dryRun
          ? `dry_waste_gl_${ctx.idempotencyKey}`
          : `waste_gl_${ctx.idempotencyKey}`,
        createdBy: ctx.actorId,
        lines: [
          {
            system_role: 'waste_expense',
            debit_piasters: costPiasters,
            credit_piasters: 0,
            memo: `Waste expense (${input.warehouse_id} / ${input.item_id}): ${input.reason}`,
          },
          {
            system_role: 'inventory_asset',
            debit_piasters: 0,
            credit_piasters: costPiasters,
            memo: `Inventory reduction for waste (${input.item_id})`,
          },
        ],
      });
      journalEntryId = je.journal_entry_id;
    }

    return {
      movement_id: movementId,
      warehouse_id: input.warehouse_id,
      item_id: input.item_id,
      qty_base_units: input.qty_base_units,
      cost_piasters_total: costPiasters,
      journal_entry_id: journalEntryId,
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
  save_as_draft?: boolean;
  cost_center_id?: string;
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
  status?: 'draft' | 'reconciled';
  docstatus?: 0 | 1;
  cost_center_id?: string | null;
  reconciled_at: string;
  journal_entry_id: string | null;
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
    'Reconciles physical counts, rebuilds avg_cost_milli_piasters projection from stock_movements, posts variance GL (5030/1210), and writes stock_valuations snapshots.',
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
    const rawSaveAsDraft = obj['save_as_draft'];
    const saveAsDraft =
      rawSaveAsDraft === true ||
      rawSaveAsDraft === 1 ||
      rawSaveAsDraft === '1' ||
      rawSaveAsDraft === 'true';
    return {
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.stock.reconcile'),
      counted_lines: countedLines,
      approved_by_user_id: requireString(obj, 'approved_by_user_id', 'inventory.stock.reconcile'),
      counted_by: optionalString(obj, 'counted_by'),
      as_of_date: optionalString(obj, 'as_of_date'),
      save_as_draft: saveAsDraft,
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId: (_input, output) => output.stock_count_id,
  buildOutboxEvent: (_input, output) => {
    if (output.docstatus === 0 || output.status === 'draft') {
      return null;
    }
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
  handler: (ctx, input) => {
    if (input.save_as_draft || input.cost_center_id) {
      ensureV26Schema(ctx.db);
    }
    const v26Applied = isV26SchemaApplied(ctx.db);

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

    const branchId = assertWarehouseBelongsToBranch(ctx.db, input.warehouse_id);
    const stockCountId = `cnt_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const asOfDate = input.as_of_date ?? nowIso.slice(0, 10);
    if (!input.save_as_draft) {
      assertInventoryPeriodOpen(ctx.db, branchId, asOfDate);
    }
    const countedBy = input.counted_by ?? ctx.actorId ?? input.approved_by_user_id;
    const resolvedCostCenterId = v26Applied
      ? input.cost_center_id
        ? validateInventoryCostCenterId(ctx.db, input.cost_center_id)
        : resolveDefaultInventoryCostCenterId(ctx.db, branchId)
      : null;

    interface PreparedCountLine {
      index: number;
      itemId: string;
      systemQty: number;
      countedQty: number;
      varianceQty: number;
      avgCostMilli: number;
      varianceCostPiasters: number;
    }

    const preparedLines: PreparedCountLine[] = [];
    let totalShortagePiasters = 0;
    let totalOveragePiasters = 0;

    for (let i = 0; i < input.counted_lines.length; i += 1) {
      const line = input.counted_lines[i];
      if (!line) continue;

      let systemQty: number;
      let avgCostMilli: number;
      if (input.save_as_draft) {
        const whCost = getWarehouseItemCost(ctx.db, input.warehouse_id, line.item_id);
        const qtyRow = ctx.db
          .prepare(
            `SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty
             FROM stock_movements
             WHERE warehouse_id = ? AND item_id = ?`,
          )
          .get(input.warehouse_id, line.item_id) as { qty: number } | undefined;
        systemQty = Number(qtyRow?.qty ?? 0);
        avgCostMilli = Math.max(0, whCost.avgCostMilliPiasters);
      } else {
        const projectionBefore = rebuildItemCostProjection(ctx.db, line.item_id, input.warehouse_id);
        systemQty = projectionBefore.qtyBaseUnits;
        avgCostMilli = projectionBefore.avgCostMilliPiasters;
      }

      const varianceQty = line.counted_qty_base_units - systemQty;
      const varianceCostPiasters = Math.round((varianceQty * avgCostMilli) / 1000);

      if (varianceCostPiasters < 0) {
        totalShortagePiasters += Math.abs(varianceCostPiasters);
      } else if (varianceCostPiasters > 0) {
        totalOveragePiasters += varianceCostPiasters;
      }

      preparedLines.push({
        index: i,
        itemId: line.item_id,
        systemQty,
        countedQty: line.counted_qty_base_units,
        varianceQty,
        avgCostMilli,
        varianceCostPiasters,
      });
    }

    if (input.save_as_draft) {
      ctx.db
        .prepare(
          `INSERT INTO stock_counts (
            id, warehouse_id, status, counted_by, approved_by, journal_entry_id,
            idempotency_key, created_at, reconciled_at, docstatus, cost_center_id
          ) VALUES (?, ?, 'draft', ?, ?, NULL, ?, ?, NULL, 0, ?)`,
        )
        .run(
          stockCountId,
          input.warehouse_id,
          countedBy,
          input.approved_by_user_id,
          `cnt_${ctx.idempotencyKey}`,
          nowIso,
          resolvedCostCenterId,
        );

      const draftSummaries: ReconciledItemSummary[] = [];
      for (const prep of preparedLines) {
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
            prep.itemId,
            prep.systemQty,
            prep.countedQty,
            prep.varianceQty,
            prep.varianceCostPiasters,
          );

        draftSummaries.push({
          item_id: prep.itemId,
          system_qty_base_units: prep.systemQty,
          counted_qty_base_units: prep.countedQty,
          variance_qty_base_units: prep.varianceQty,
          variance_cost_piasters: prep.varianceCostPiasters,
          rebuilt_avg_cost_milli_piasters: prep.avgCostMilli,
          valuation_id: '',
        });
      }

      return {
        stock_count_id: stockCountId,
        warehouse_id: input.warehouse_id,
        status: 'draft',
        docstatus: 0,
        cost_center_id: resolvedCostCenterId,
        reconciled_at: '',
        journal_entry_id: null,
        items: draftSummaries,
      };
    }

    let journalEntryId: string | null = null;
    const glLines: InventoryJournalLineInput[] = [];
    if (totalShortagePiasters > 0) {
      glLines.push(
        {
          system_role: 'inventory_waste_adjustment',
          cost_center_id: resolvedCostCenterId,
          debit_piasters: totalShortagePiasters,
          credit_piasters: 0,
          memo: `Stock count shortage adjustment (${stockCountId})`,
        },
        {
          system_role: 'inventory_asset',
          cost_center_id: resolvedCostCenterId,
          debit_piasters: 0,
          credit_piasters: totalShortagePiasters,
          memo: `Inventory reduction for count shortage (${stockCountId})`,
        },
      );
    }
    if (totalOveragePiasters > 0) {
      glLines.push(
        {
          system_role: 'inventory_asset',
          cost_center_id: resolvedCostCenterId,
          debit_piasters: totalOveragePiasters,
          credit_piasters: 0,
          memo: `Inventory increase for count overage (${stockCountId})`,
        },
        {
          system_role: 'inventory_waste_adjustment',
          cost_center_id: resolvedCostCenterId,
          debit_piasters: 0,
          credit_piasters: totalOveragePiasters,
          memo: `Stock count overage gain (${stockCountId})`,
        },
      );
    }

    if (glLines.length > 0) {
      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId,
        entryDate: asOfDate,
        description: `Stock reconciliation variance (${input.warehouse_id} / ${stockCountId})`,
        referenceType: 'stock_reconciliation',
        referenceId: stockCountId,
        idempotencyKey: ctx.dryRun
          ? `dry_rec_gl_${ctx.idempotencyKey}`
          : `rec_gl_${ctx.idempotencyKey}`,
        createdBy: ctx.actorId ?? input.approved_by_user_id,
        lines: glLines,
      });
      journalEntryId = je.journal_entry_id;
    }

    if (v26Applied) {
      ctx.db
        .prepare(
          `INSERT INTO stock_counts (
            id, warehouse_id, status, counted_by, approved_by, journal_entry_id,
            idempotency_key, created_at, reconciled_at, docstatus, cost_center_id
          ) VALUES (?, ?, 'reconciled', ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          stockCountId,
          input.warehouse_id,
          countedBy,
          input.approved_by_user_id,
          journalEntryId,
          `cnt_${ctx.idempotencyKey}`,
          nowIso,
          nowIso,
          resolvedCostCenterId,
        );
    } else {
      ctx.db
        .prepare(
          `INSERT INTO stock_counts (
            id, warehouse_id, status, counted_by, approved_by, journal_entry_id,
            idempotency_key, created_at, reconciled_at
          ) VALUES (?, ?, 'reconciled', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          stockCountId,
          input.warehouse_id,
          countedBy,
          input.approved_by_user_id,
          journalEntryId,
          `cnt_${ctx.idempotencyKey}`,
          nowIso,
          nowIso,
        );
    }

    const summaries: ReconciledItemSummary[] = [];

    for (const prep of preparedLines) {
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
          prep.itemId,
          prep.systemQty,
          prep.countedQty,
          prep.varianceQty,
          prep.varianceCostPiasters,
        );

      if (prep.varianceQty !== 0) {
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
            prep.itemId,
            prep.varianceQty,
            prep.avgCostMilli,
            Math.abs(prep.varianceCostPiasters),
            stockCountId,
            `rec_${ctx.idempotencyKey}_${prep.index}`,
            ctx.actorType,
            ctx.actorId,
            nowIso,
          );
      }

      const projectionAfter = rebuildItemCostProjection(ctx.db, prep.itemId, input.warehouse_id);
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
          input.warehouse_id,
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

    return {
      stock_count_id: stockCountId,
      warehouse_id: input.warehouse_id,
      status: 'reconciled',
      docstatus: 1,
      cost_center_id: resolvedCostCenterId,
      reconciled_at: nowIso,
      journal_entry_id: journalEntryId,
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

export type StockBalanceRow = Omit<ItemBalanceEntry, 'avgCostMilliPiasters'> & {
  avgCostMilliPiasters: number | null;
};

export interface StockBalancesOutput {
  warehouse_id: string;
  branch_id: string;
  items: StockBalanceRow[];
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
    const branchId = assertWarehouseBelongsToBranch(ctx.db, input.warehouse_id, input.branch_id);
    const canViewCost = canActorViewItemCost(
      ctx.db,
      ctx.actorType,
      ctx.actorId,
      ctx.subjectUserId,
    );
    const rawItems = computeAvailableToSell(ctx.db, input.warehouse_id, branchId);
    const items: StockBalanceRow[] = canViewCost
      ? rawItems
      : rawItems.map((row) => ({ ...row, avgCostMilliPiasters: null }));
    return {
      warehouse_id: input.warehouse_id,
      branch_id: branchId,
      items,
    };
  },
});

// 31. inventory.supplier.list
export interface SupplierListInput {
  branch_id?: string;
  include_inactive?: boolean;
  search?: string;
}

export interface SupplierSummaryRow {
  id: string;
  name: string;
  phone: string | null;
  tax_id: string | null;
  payment_terms: string | null;
  is_active: number;
  created_at: string;
  total_invoiced_piasters: number;
  total_paid_piasters: number;
  payable_balance_piasters: number;
}

export interface SupplierListOutput {
  count: number;
  suppliers: SupplierSummaryRow[];
}

export const inventorySupplierListAction = defineAction<SupplierListInput, SupplierListOutput>({
  name: 'inventory.supplier.list',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  description: 'Lists suppliers with invoiced, paid, and remaining payable balances.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'suppliers',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'inventory.supplier.list');
    return {
      branch_id: optionalString(obj, 'branch_id'),
      include_inactive:
        obj['include_inactive'] === true ||
        obj['include_inactive'] === 1 ||
        obj['include_inactive'] === 'true',
      search: optionalString(obj, 'search'),
    };
  },
  getEntityId: () => 'suppliers_list',
  handler(ctx, input) {
    const joinBranchClause = input.branch_id ? 'AND pi.branch_id = ?' : '';
    const whereClauses: string[] = [];
    const params: string[] = [];

    if (input.branch_id) {
      params.push(input.branch_id);
    }
    if (!input.include_inactive) {
      whereClauses.push('s.is_active = 1');
    }
    if (input.search) {
      whereClauses.push('(lower(s.name) LIKE ? OR lower(COALESCE(s.phone, \'\')) LIKE ?)');
      const needle = `%${input.search.toLowerCase()}%`;
      params.push(needle, needle);
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const v26Applied = isV26SchemaApplied(ctx.db);
    const activeInvoiceCondition = v26Applied
      ? "pi.docstatus = 1 AND pi.status <> 'reversed'"
      : "pi.status <> 'reversed'";

    const rawRows = ctx.db
      .prepare(
        `SELECT s.id, s.name, s.phone, s.tax_id, s.payment_terms, s.is_active, s.created_at,
                COALESCE(SUM(CASE WHEN ${activeInvoiceCondition} THEN pi.total_piasters ELSE 0 END), 0) AS total_invoiced_piasters,
                COALESCE(SUM(CASE WHEN ${activeInvoiceCondition} THEN pi.paid_amount_piasters ELSE 0 END), 0) AS total_paid_piasters
         FROM suppliers s
         LEFT JOIN purchase_invoices pi ON pi.supplier_id = s.id ${joinBranchClause}
         ${whereSql}
         GROUP BY s.id, s.name, s.phone, s.tax_id, s.payment_terms, s.is_active, s.created_at
         ORDER BY s.name ASC`,
      )
      .all(...params) as unknown as Array<{
      id: string;
      name: string;
      phone: string | null;
      tax_id: string | null;
      payment_terms: string | null;
      is_active: number;
      created_at: string;
      total_invoiced_piasters: number;
      total_paid_piasters: number;
    }>;

    const suppliers: SupplierSummaryRow[] = rawRows.map((r) => {
      const invoiced = Number(r.total_invoiced_piasters ?? 0);
      const paid = Number(r.total_paid_piasters ?? 0);
      return {
        ...r,
        total_invoiced_piasters: invoiced,
        total_paid_piasters: paid,
        payable_balance_piasters: Math.max(0, invoiced - paid),
      };
    });

    return { count: suppliers.length, suppliers };
  },
});

// 32. inventory.purchase.list
export interface PurchaseListInput {
  branch_id?: string;
  supplier_id?: string;
  status?: string;
  limit: number;
  offset: number;
}

export interface PurchaseListOutput {
  total_count: number;
  limit: number;
  offset: number;
  invoices: Array<Record<string, unknown>>;
}

export const inventoryPurchaseListAction = defineAction<PurchaseListInput, PurchaseListOutput>({
  name: 'inventory.purchase.list',
  module: 'inventory',
  permissionCode: 'inventory.stock.read',
  description: 'Lists branch-scoped purchase invoices with line items and supplier payable status.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'purchase_invoices',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'inventory.purchase.list');
    const rawLimit = optionalInt(obj, 'limit') ?? 100;
    const rawOffset = optionalInt(obj, 'offset') ?? 0;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      supplier_id: optionalString(obj, 'supplier_id'),
      status: optionalString(obj, 'status'),
      limit: Math.max(1, Math.min(250, rawLimit)),
      offset: Math.max(0, rawOffset),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'purchase_invoices_list',
  handler(ctx, input) {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('pi.branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.supplier_id) {
      clauses.push('pi.supplier_id = ?');
      params.push(input.supplier_id);
    }
    if (input.status) {
      clauses.push('pi.status = ?');
      params.push(input.status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = ctx.db
      .prepare(`SELECT COUNT(*) AS cnt FROM purchase_invoices pi ${whereSql}`)
      .get(...params) as { cnt: number } | undefined;
    const totalCount = Number(countRow?.cnt ?? 0);

    const v26Applied = isV26SchemaApplied(ctx.db);
    const extraCols = v26Applied
      ? ', pi.docstatus, pi.amended_from, pi.cost_center_id, pi.cancel_reason, pi.reversal_journal_entry_id'
      : '';

    const invoiceRows = ctx.db
      .prepare(
        `SELECT pi.id, pi.branch_id, pi.warehouse_id, w.name AS warehouse_name,
                pi.supplier_id, s.name AS supplier_name,
                pi.invoice_number, pi.invoice_date,
                pi.subtotal_piasters, pi.vat_piasters, pi.total_piasters,
                pi.paid_amount_piasters, pi.status, pi.journal_entry_id, pi.created_at${extraCols}
         FROM purchase_invoices pi
         JOIN suppliers s ON s.id = pi.supplier_id
         JOIN warehouses w ON w.id = pi.warehouse_id
         ${whereSql}
         ORDER BY pi.created_at DESC, pi.rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, input.limit, input.offset) as unknown as Array<Record<string, unknown>>;

    const lineStmt = ctx.db.prepare(
      `SELECT pil.id, pil.item_id, i.name AS item_name, i.sku,
              pil.purchase_qty, pil.quantity_base_units,
              pil.unit_cost_milli_piasters, pil.line_net_piasters,
              pil.line_vat_piasters, pil.line_total_piasters
       FROM purchase_invoice_lines pil
       JOIN items i ON i.id = pil.item_id
       WHERE pil.purchase_invoice_id = ?
       ORDER BY pil.rowid ASC`,
    );

    const invoices = invoiceRows.map((inv) => ({
      ...inv,
      lines: lineStmt.all(String(inv['id'])),
    }));

    return {
      total_count: totalCount,
      limit: input.limit,
      offset: input.offset,
      invoices,
    };
  },
});

// 33. inventory.warehouse.update
export interface WarehouseUpdateInput {
  warehouse_id: string;
  name?: string;
  is_default_prep_warehouse?: 0 | 1;
  is_active?: 0 | 1;
}

export interface WarehouseUpdateOutput {
  id: string;
  branch_id: string;
  name: string;
  is_default_prep_warehouse: number;
  is_active: number;
}

export const inventoryWarehouseUpdateAction = defineAction<
  WarehouseUpdateInput,
  WarehouseUpdateOutput
>({
  name: 'inventory.warehouse.update',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description: 'Updates warehouse name, default prep flag, or active status with branch safety.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'warehouses',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.warehouse.update');
    return {
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.warehouse.update'),
      name: optionalString(obj, 'name'),
      is_default_prep_warehouse:
        obj['is_default_prep_warehouse'] === undefined
          ? undefined
          : optionalBoolBit(obj, 'is_default_prep_warehouse', 0),
      is_active:
        obj['is_active'] === undefined ? undefined : optionalBoolBit(obj, 'is_active', 1),
    };
  },
  getEntityId: (input) => input.warehouse_id,
  handler(ctx, input) {
    const current = ctx.db
      .prepare(
        'SELECT id, branch_id, name, is_default_prep_warehouse, is_active FROM warehouses WHERE id = ?',
      )
      .get(input.warehouse_id) as unknown as WarehouseUpdateOutput | undefined;
    if (!current) {
      throw new Error(`WAREHOUSE_NOT_FOUND: '${input.warehouse_id}'`);
    }

    const nextActive = input.is_active !== undefined ? input.is_active : current.is_active;
    if (current.is_active === 1 && nextActive === 0) {
      const cnt = ctx.db
        .prepare('SELECT COUNT(*) AS cnt FROM warehouses WHERE branch_id = ? AND is_active = 1')
        .get(current.branch_id) as { cnt: number } | undefined;
      if (Number(cnt?.cnt ?? 0) <= 1) {
        throw new Error(
          'LAST_ACTIVE_WAREHOUSE_PROTECTED: cannot deactivate the last active warehouse in this branch',
        );
      }
    }

    const nextDefault =
      input.is_default_prep_warehouse !== undefined
        ? input.is_default_prep_warehouse
        : current.is_default_prep_warehouse;
    if (nextDefault === 1) {
      ctx.db
        .prepare('UPDATE warehouses SET is_default_prep_warehouse = 0 WHERE branch_id = ? AND id <> ?')
        .run(current.branch_id, current.id);
    }

    const nextName = input.name ?? current.name;
    ctx.db
      .prepare(
        'UPDATE warehouses SET name = ?, is_default_prep_warehouse = ?, is_active = ? WHERE id = ?',
      )
      .run(nextName, nextDefault, nextActive, current.id);

    return {
      id: current.id,
      branch_id: current.branch_id,
      name: nextName,
      is_default_prep_warehouse: nextDefault,
      is_active: nextActive,
    };
  },
});

// 34. inventory.category.update
export interface CategoryUpdateInput {
  category_id: string;
  name?: string;
  sort_order?: number;
}

export interface CategoryUpdateOutput {
  id: string;
  name: string;
  sort_order: number;
}

export const inventoryCategoryUpdateAction = defineAction<
  CategoryUpdateInput,
  CategoryUpdateOutput
>({
  name: 'inventory.category.update',
  module: 'inventory',
  permissionCode: 'inventory.item.manage',
  description: 'Updates item category name or sort order.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'categories',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.category.update');
    return {
      category_id: requireString(obj, 'category_id', 'inventory.category.update'),
      name: optionalString(obj, 'name'),
      sort_order: optionalInt(obj, 'sort_order'),
    };
  },
  getEntityId: (input) => input.category_id,
  handler(ctx, input) {
    const current = ctx.db
      .prepare('SELECT id, name, sort_order FROM categories WHERE id = ?')
      .get(input.category_id) as unknown as CategoryUpdateOutput | undefined;
    if (!current) {
      throw new Error(`CATEGORY_NOT_FOUND: '${input.category_id}'`);
    }
    const nextName = input.name ?? current.name;
    const nextOrder = input.sort_order ?? current.sort_order;
    ctx.db
      .prepare('UPDATE categories SET name = ?, sort_order = ? WHERE id = ?')
      .run(nextName, nextOrder, current.id);
    return { id: current.id, name: nextName, sort_order: nextOrder };
  },
});

// 35. inventory.supplier.update
export interface SupplierUpdateInput {
  supplier_id: string;
  name?: string;
  phone?: string | null;
  tax_id?: string | null;
  payment_terms?: string | null;
  is_active?: 0 | 1;
}

export interface SupplierUpdateOutput {
  id: string;
  name: string;
  phone: string | null;
  tax_id: string | null;
  payment_terms: string | null;
  is_active: number;
}

export const inventorySupplierUpdateAction = defineAction<
  SupplierUpdateInput,
  SupplierUpdateOutput
>({
  name: 'inventory.supplier.update',
  module: 'inventory',
  permissionCode: 'inventory.supplier.manage',
  description: 'Updates supplier contact, tax info, payment terms, or active status.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'suppliers',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.supplier.update');
    const phoneRaw = obj['phone'];
    const taxRaw = obj['tax_id'];
    const termsRaw = obj['payment_terms'];
    return {
      supplier_id: requireString(obj, 'supplier_id', 'inventory.supplier.update'),
      name: optionalString(obj, 'name'),
      phone:
        phoneRaw === null
          ? null
          : typeof phoneRaw === 'string'
            ? phoneRaw.trim() || null
            : undefined,
      tax_id:
        taxRaw === null ? null : typeof taxRaw === 'string' ? taxRaw.trim() || null : undefined,
      payment_terms:
        termsRaw === null
          ? null
          : typeof termsRaw === 'string'
            ? termsRaw.trim() || null
            : undefined,
      is_active:
        obj['is_active'] === undefined ? undefined : optionalBoolBit(obj, 'is_active', 1),
    };
  },
  getEntityId: (input) => input.supplier_id,
  handler(ctx, input) {
    const current = ctx.db
      .prepare('SELECT id, name, phone, tax_id, payment_terms, is_active FROM suppliers WHERE id = ?')
      .get(input.supplier_id) as unknown as SupplierUpdateOutput | undefined;
    if (!current) {
      throw new Error(`SUPPLIER_NOT_FOUND: '${input.supplier_id}'`);
    }
    const nextName = input.name ?? current.name;
    const nextPhone = input.phone !== undefined ? input.phone : current.phone;
    const nextTaxId = input.tax_id !== undefined ? input.tax_id : current.tax_id;
    const nextTerms = input.payment_terms !== undefined ? input.payment_terms : current.payment_terms;
    const nextActive = input.is_active !== undefined ? input.is_active : current.is_active;

    ctx.db
      .prepare(
        `UPDATE suppliers
         SET name = ?, phone = ?, tax_id = ?, payment_terms = ?, is_active = ?
         WHERE id = ?`,
      )
      .run(nextName, nextPhone, nextTaxId, nextTerms, nextActive, current.id);

    return {
      id: current.id,
      name: nextName,
      phone: nextPhone,
      tax_id: nextTaxId,
      payment_terms: nextTerms,
      is_active: nextActive,
    };
  },
});
