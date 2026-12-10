import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defineAction } from '@nexcore/core';
import { ensureV26Schema, isV26SchemaApplied } from '@nexcore/database';
import { rebuildItemCostProjection } from '../costing-engine.js';
import { assertWarehouseBelongsToBranch } from '../stock-parity.js';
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

function optionalNullableString(
  obj: Record<string, unknown>,
  field: string,
): string | null | undefined {
  if (!(field in obj) || obj[field] === undefined) {
    return undefined;
  }
  const val = obj[field];
  if (val === null) {
    return null;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string or null`);
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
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

function optionalBoolBit(
  obj: Record<string, unknown>,
  field: string,
  defaultBit: 0 | 1,
): 0 | 1 {
  const raw = obj[field];
  if (raw === undefined || raw === null) return defaultBit;
  if (raw === true || raw === 1 || raw === '1' || raw === 'true') return 1;
  if (raw === false || raw === 0 || raw === '0' || raw === 'false') return 0;
  throw new Error(`${field} must be boolean or 0/1`);
}

function optionalBitIfPresent(obj: Record<string, unknown>, field: string): 0 | 1 | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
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

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

// ============================================================
// 1. inventory.category.create
// ============================================================
export interface CategoryCreateInput {
  id?: string;
  name: string;
  sort_order?: number;
}

export interface CategoryCreateOutput {
  category_id: string;
  name: string;
  sort_order: number;
}

export const inventoryCategoryCreateAction = defineAction<
  CategoryCreateInput,
  CategoryCreateOutput
>({
  name: 'inventory.category.create',
  module: 'inventory',
  permissionCode: 'inventory.item.manage',
  description: 'Creates a catalog category with automatic sort order assignment.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'categories',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.category.create');
    return {
      id: optionalString(obj, 'id'),
      name: requireString(obj, 'name', 'inventory.category.create'),
      sort_order: optionalInt(obj, 'sort_order'),
    };
  },
  getEntityId(_input, output) {
    return output.category_id;
  },
  handler(ctx, input) {
    const categoryId = input.id ?? `cat_${crypto.randomUUID().slice(0, 8)}`;
    let sortOrder = input.sort_order;
    if (sortOrder === undefined) {
      const maxRow = ctx.db
        .prepare('SELECT COALESCE(MAX(sort_order), 0) AS mx FROM categories')
        .get() as unknown as { mx: number } | undefined;
      sortOrder = Number(maxRow?.mx ?? 0) + 1;
    }

    ctx.db
      .prepare('INSERT INTO categories (id, name, sort_order) VALUES (?, ?, ?)')
      .run(categoryId, input.name, sortOrder);

    return {
      category_id: categoryId,
      name: input.name,
      sort_order: sortOrder,
    };
  },
});

// ============================================================
// 2. inventory.warehouse.create
// ============================================================
export interface WarehouseCreateInput {
  id?: string;
  branch_id: string;
  name: string;
  is_default_prep_warehouse?: 0 | 1;
}

export interface WarehouseCreateOutput {
  warehouse_id: string;
  branch_id: string;
  name: string;
  is_default_prep_warehouse: 0 | 1;
  created_at: string;
}

export const inventoryWarehouseCreateAction = defineAction<
  WarehouseCreateInput,
  WarehouseCreateOutput
>({
  name: 'inventory.warehouse.create',
  module: 'inventory',
  permissionCode: 'inventory.stock.manage',
  description: 'Creates a warehouse under an active branch.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'warehouses',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.warehouse.create');
    return {
      id: optionalString(obj, 'id'),
      branch_id: requireString(obj, 'branch_id', 'inventory.warehouse.create'),
      name: requireString(obj, 'name', 'inventory.warehouse.create'),
      is_default_prep_warehouse: optionalBoolBit(obj, 'is_default_prep_warehouse', 0),
    };
  },
  getEntityId(_input, output) {
    return output.warehouse_id;
  },
  handler(ctx, input) {
    const branchRow = ctx.db
      .prepare('SELECT id FROM branches WHERE id = ? AND is_active = 1')
      .get(input.branch_id) as unknown as { id: string } | undefined;
    if (!branchRow) {
      throw new Error(`BRANCH_NOT_FOUND_OR_INACTIVE: '${input.branch_id}'`);
    }

    const warehouseId = input.id ?? `wh_${crypto.randomUUID().slice(0, 8)}`;
    const isDefault = input.is_default_prep_warehouse ?? 0;
    const createdAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO warehouses (id, branch_id, name, is_default_prep_warehouse, is_active, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
      )
      .run(warehouseId, input.branch_id, input.name, isDefault, createdAt);

    return {
      warehouse_id: warehouseId,
      branch_id: input.branch_id,
      name: input.name,
      is_default_prep_warehouse: isDefault,
      created_at: createdAt,
    };
  },
});

// ============================================================
// 3. inventory.branch.setup
// ============================================================
export interface BranchSetupInput {
  branch_id?: string;
  organization_id?: string;
  code?: string;
  name: string;
  address?: string | null;
  phone?: string | null;
  warehouse_name?: string;
  preset?: 'retail' | 'fnb' | 'services' | 'contracting' | 'furniture' | 'hybrid';
  is_local_server?: 0 | 1;
  tax_rate_bps?: number;
  vat_bps?: number;
  service_charge_bps?: number;
  service_charge_scope?: 'dine_in' | 'none';
  price_includes_tax?: 0 | 1;
  cash_rounding_step_piasters?: 1 | 5 | 10 | 25 | 50 | 100;
}

export interface BranchSetupOutput {
  branch_id: string;
  code: string;
  name: string;
  tax_policy_id: string;
  device_id: string;
  warehouse_id: string;
  cost_center_id?: string | null;
}

const VALID_ROUNDING_STEPS = new Set([1, 5, 10, 25, 50, 100]);

export const inventoryBranchSetupAction = defineAction<BranchSetupInput, BranchSetupOutput>({
  name: 'inventory.branch.setup',
  module: 'inventory',
  permissionCode: 'core.branch.manage',
  description:
    'Atomically provisions a new branch with its initial v1 tax policy, POS device, and default warehouse.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'branches',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.branch.setup');
    const name = requireString(obj, 'name', 'inventory.branch.setup');
    const presetRaw = optionalString(obj, 'preset') ?? 'retail';
    if (
      presetRaw !== 'retail' &&
      presetRaw !== 'fnb' &&
      presetRaw !== 'services' &&
      presetRaw !== 'contracting' &&
      presetRaw !== 'furniture' &&
      presetRaw !== 'hybrid'
    ) {
      throw new Error(
        'inventory.branch.setup.preset must be retail, fnb, services, contracting, furniture, or hybrid',
      );
    }
    const taxRateBps =
      optionalInt(obj, 'tax_rate_bps') ?? optionalInt(obj, 'vat_bps') ?? 1400;
    if (taxRateBps < 0) {
      throw new Error('inventory.branch.setup.tax_rate_bps must be >= 0');
    }
    const serviceChargeBps = optionalInt(obj, 'service_charge_bps');
    if (serviceChargeBps !== undefined && serviceChargeBps < 0) {
      throw new Error('inventory.branch.setup.service_charge_bps must be >= 0');
    }
    const scopeRaw = optionalString(obj, 'service_charge_scope');
    if (scopeRaw !== undefined && scopeRaw !== 'dine_in' && scopeRaw !== 'none') {
      throw new Error('inventory.branch.setup.service_charge_scope must be dine_in or none');
    }
    const roundingStep = optionalInt(obj, 'cash_rounding_step_piasters') ?? 5;
    if (!VALID_ROUNDING_STEPS.has(roundingStep)) {
      throw new Error(
        'inventory.branch.setup.cash_rounding_step_piasters must be one of 1, 5, 10, 25, 50, 100',
      );
    }

    return {
      branch_id: optionalString(obj, 'branch_id'),
      organization_id: optionalString(obj, 'organization_id'),
      code: optionalString(obj, 'code')?.toUpperCase(),
      name,
      address: optionalNullableString(obj, 'address'),
      phone: optionalNullableString(obj, 'phone'),
      warehouse_name: optionalString(obj, 'warehouse_name'),
      preset: presetRaw,
      is_local_server: optionalBoolBit(obj, 'is_local_server', 0),
      tax_rate_bps: taxRateBps,
      vat_bps: taxRateBps,
      service_charge_bps: serviceChargeBps,
      service_charge_scope: scopeRaw,
      price_includes_tax: optionalBoolBit(obj, 'price_includes_tax', 1),
      cash_rounding_step_piasters: roundingStep as 1 | 5 | 10 | 25 | 50 | 100,
    };
  },
  getEntityId(_input, output) {
    return output.branch_id;
  },
  handler(ctx, input) {
    const nowIso = new Date().toISOString();
    const orgRow = ctx.db.prepare('SELECT id FROM organizations LIMIT 1').get() as unknown as
      | { id: string }
      | undefined;
    const organizationId = input.organization_id ?? orgRow?.id ?? 'org_default';

    const branchId = input.branch_id ?? `branch_${crypto.randomUUID()}`;
    const branchCode = input.code ?? `BR-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const taxPolicyId = `tax_${crypto.randomUUID()}`;
    const deviceId = `dev_${crypto.randomUUID()}`;
    const warehouseId = `wh_${crypto.randomUUID().slice(0, 8)}`;
    const warehouseName = input.warehouse_name ?? `مخزن ${input.name}`;

    const isHospitalityPreset = input.preset === 'fnb' || input.preset === 'hybrid';
    const serviceChargeBps =
      input.service_charge_bps ?? (isHospitalityPreset ? 1200 : 0);
    const serviceScope =
      input.service_charge_scope ?? (isHospitalityPreset ? 'dine_in' : 'none');

    ctx.db
      .prepare(
        `INSERT INTO branches (
          id, organization_id, code, name, address, phone, is_active, is_local_server, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        branchId,
        organizationId,
        branchCode,
        input.name,
        input.address ?? null,
        input.phone ?? null,
        input.is_local_server ?? 0,
        nowIso,
      );

    ctx.db
      .prepare(
        `INSERT INTO branch_tax_policies (
          id, branch_id, policy_version, tax_rate_bps, service_charge_bps,
          service_charge_scope, service_base_config, price_includes_tax,
          cash_rounding_step_piasters, effective_from, created_by, created_at
        ) VALUES (?, ?, 1, ?, ?, ?, 'net_after_discount', ?, ?, ?, ?, ?)`,
      )
      .run(
        taxPolicyId,
        branchId,
        input.tax_rate_bps ?? 1400,
        serviceChargeBps,
        serviceScope,
        input.price_includes_tax ?? 1,
        input.cash_rounding_step_piasters ?? 5,
        nowIso.slice(0, 10),
        ctx.actorId ?? ctx.actorType,
        nowIso,
      );

    const rawToken = `nxd_${crypto.randomBytes(24).toString('hex')}`;
    ctx.db
      .prepare(
        `INSERT INTO devices (
          id, branch_id, code, name, device_type, device_token_hash, last_sequence_number, is_active, created_at
        ) VALUES (?, ?, ?, ?, 'pos', ?, 0, 1, ?)`,
      )
      .run(
        deviceId,
        branchId,
        `DEV-${branchCode}`,
        `نقطة بيع — ${input.name}`,
        sha256Hex(rawToken),
        nowIso,
      );

    ctx.db
      .prepare(
        `INSERT INTO warehouses (
          id, branch_id, name, is_default_prep_warehouse, is_active, created_at
        ) VALUES (?, ?, ?, 1, 1, ?)`,
      )
      .run(warehouseId, branchId, warehouseName, nowIso);

    let costCenterId: string | null = null;
    if (isV26SchemaApplied(ctx.db)) {
      ctx.db
        .prepare(
          `INSERT OR IGNORE INTO cost_centers (
            id, branch_id, code, name, parent_cost_center_id, is_group, is_default, is_active, created_at
          ) VALUES ('cc_root', NULL, 'CC-ROOT', 'مراكز التكلفة الرئيسية', NULL, 1, 0, 1, ?)`,
        )
        .run(nowIso);

      costCenterId = `cc_${branchId}`;
      ctx.db
        .prepare(
          `INSERT OR IGNORE INTO cost_centers (
            id, branch_id, code, name, parent_cost_center_id, is_group, is_default, is_active, created_at
          ) VALUES (?, ?, ?, ?, 'cc_root', 0, 1, 1, ?)`,
        )
        .run(costCenterId, branchId, `CC-${branchCode}`, `مركز تكلفة ${input.name}`, nowIso);
    }

    return {
      branch_id: branchId,
      code: branchCode,
      name: input.name,
      tax_policy_id: taxPolicyId,
      device_id: deviceId,
      warehouse_id: warehouseId,
      cost_center_id: costCenterId,
    };
  },
});

// ============================================================
// 4. inventory.item.update
// ============================================================
export interface ItemUpdateInput {
  item_id: string;
  name?: string;
  barcode?: string | null;
  category_id?: string;
  sale_price_piasters?: number;
  reorder_level_base_units?: number;
  prep_station?: 'bar' | 'kitchen' | 'none';
  vat_applicable?: 0 | 1;
  is_active?: 0 | 1;
  color?: string;
}

export interface UpdatedItemRecord {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string;
  item_type: string;
  base_unit: string;
  sale_price_piasters: number;
  avg_cost_milli_piasters: number;
  reorder_level_base_units: number;
  prep_station: string;
  vat_applicable: number;
  is_active: number;
}

export interface ItemUpdateOutput {
  item_id: string;
  updated_at: string;
  item: UpdatedItemRecord;
}

export const inventoryItemUpdateAction = defineAction<ItemUpdateInput, ItemUpdateOutput>({
  name: 'inventory.item.update',
  module: 'inventory',
  permissionCode: 'inventory.item.manage',
  description: 'Updates allowed catalog item attributes and optional POS swatch color with full audit logging.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'items',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.item.update');
    const itemId = requireString(obj, 'item_id', 'inventory.item.update');

    let name: string | undefined;
    if ('name' in obj && obj['name'] !== undefined) {
      name = requireString(obj, 'name', 'inventory.item.update');
    }

    const salePrice = optionalInt(obj, 'sale_price_piasters');
    if (salePrice !== undefined && salePrice < 0) {
      throw new Error('inventory.item.update.sale_price_piasters must be >= 0');
    }

    const reorder = optionalInt(obj, 'reorder_level_base_units');
    if (reorder !== undefined && reorder < 0) {
      throw new Error('inventory.item.update.reorder_level_base_units must be >= 0');
    }

    let prepStation: 'bar' | 'kitchen' | 'none' | undefined;
    const rawPrep = optionalString(obj, 'prep_station');
    if (rawPrep !== undefined) {
      if (rawPrep !== 'bar' && rawPrep !== 'kitchen' && rawPrep !== 'none') {
        throw new Error('inventory.item.update.prep_station must be bar, kitchen, or none');
      }
      prepStation = rawPrep;
    }

    return {
      item_id: itemId,
      name,
      barcode: optionalNullableString(obj, 'barcode'),
      category_id: optionalString(obj, 'category_id'),
      sale_price_piasters: salePrice,
      reorder_level_base_units: reorder,
      prep_station: prepStation,
      vat_applicable: optionalBitIfPresent(obj, 'vat_applicable'),
      is_active: optionalBitIfPresent(obj, 'is_active'),
      color: optionalString(obj, 'color'),
    };
  },
  getEntityId(input) {
    return input.item_id;
  },
  handler(ctx, input) {
    const existing = ctx.db
      .prepare(
        `SELECT id, sku, barcode, name, category_id, item_type, base_unit,
                sale_price_piasters, avg_cost_milli_piasters, reorder_level_base_units,
                prep_station, vat_applicable, is_active
         FROM items
         WHERE id = ?`,
      )
      .get(input.item_id) as unknown as UpdatedItemRecord | undefined;

    if (!existing) {
      throw new Error(`ITEM_NOT_FOUND: '${input.item_id}'`);
    }

    const nextCategoryId = input.category_id ?? existing.category_id;
    if (input.category_id !== undefined) {
      const catRow = ctx.db
        .prepare('SELECT id FROM categories WHERE id = ?')
        .get(nextCategoryId) as unknown as { id: string } | undefined;
      if (!catRow) {
        throw new Error(`CATEGORY_NOT_FOUND: '${nextCategoryId}'`);
      }
    }

    const nextName = input.name ?? existing.name;
    const nextBarcode = input.barcode !== undefined ? input.barcode : existing.barcode;
    const nextSalePrice = input.sale_price_piasters ?? existing.sale_price_piasters;
    const nextReorder = input.reorder_level_base_units ?? existing.reorder_level_base_units;
    const nextPrepStation = input.prep_station ?? existing.prep_station;
    const nextVat = input.vat_applicable ?? existing.vat_applicable;
    const nextIsActive = input.is_active ?? existing.is_active;

    ctx.db
      .prepare(
        `UPDATE items
         SET name = ?,
             barcode = ?,
             category_id = ?,
             sale_price_piasters = ?,
             reorder_level_base_units = ?,
             prep_station = ?,
             vat_applicable = ?,
             is_active = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextBarcode,
        nextCategoryId,
        nextSalePrice,
        nextReorder,
        nextPrepStation,
        nextVat,
        nextIsActive,
        input.item_id,
      );

    const nowIso = new Date().toISOString();
    if (input.color) {
      ctx.db
        .prepare(
          `INSERT OR REPLACE INTO settings (key, branch_id, value_json, updated_at)
           VALUES (?, 'GLOBAL', ?, ?)`,
        )
        .run(`item_swatch:${input.item_id}`, JSON.stringify({ color: input.color }), nowIso);
    }

    const updatedItem: UpdatedItemRecord = {
      ...existing,
      name: nextName,
      barcode: nextBarcode,
      category_id: nextCategoryId,
      sale_price_piasters: nextSalePrice,
      reorder_level_base_units: nextReorder,
      prep_station: nextPrepStation,
      vat_applicable: nextVat,
      is_active: nextIsActive,
    };

    return {
      item_id: input.item_id,
      updated_at: nowIso,
      item: updatedItem,
    };
  },
});

// ============================================================
// 5. inventory.purchase.recordWithGl
// ============================================================
export interface PurchaseWithGlLineInput {
  item_id: string;
  purchase_qty: number;
  quantity_base_units?: number;
  unit_cost_milli_piasters?: number;
  line_net_piasters: number;
  line_vat_piasters: number;
}

export interface PurchaseRecordWithGlInput {
  id?: string;
  branch_id?: string;
  warehouse_id: string;
  supplier_id: string;
  invoice_number: string;
  invoice_date: string;
  created_by?: string;
  save_as_draft?: boolean;
  cost_center_id?: string;
  lines: PurchaseWithGlLineInput[];
}

export interface PurchaseRecordWithGlOutput {
  purchase_invoice_id: string;
  supplier_id: string;
  invoice_number: string;
  subtotal_piasters: number;
  vat_input_receivable_piasters: number;
  total_piasters: number;
  status: 'draft' | 'posted';
  docstatus?: 0 | 1;
  cost_center_id?: string | null;
  journal_entry_id: string | null;
}

export const inventoryPurchaseRecordWithGlAction = defineAction<
  PurchaseRecordWithGlInput,
  PurchaseRecordWithGlOutput
>({
  name: 'inventory.purchase.recordWithGl',
  module: 'inventory',
  permissionCode: 'inventory.purchase.record',
  description:
    'Atomically records a supplier purchase invoice, stock movements, weighted-average cost rebuild, and balanced VAT-input GL journal entry.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'purchase_invoices',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.purchase.recordWithGl');
    const rawLines = parseArrayInput(obj['lines'], 'lines', 'inventory.purchase.recordWithGl');
    if (rawLines.length === 0) {
      throw new Error('inventory.purchase.recordWithGl.lines must not be empty');
    }
    const lines: PurchaseWithGlLineInput[] = rawLines.map((entry, idx) => {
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

    const rawSaveAsDraft = obj['save_as_draft'];
    const saveAsDraft =
      rawSaveAsDraft === true ||
      rawSaveAsDraft === 1 ||
      rawSaveAsDraft === '1' ||
      rawSaveAsDraft === 'true';

    return {
      id: optionalString(obj, 'id'),
      branch_id: optionalString(obj, 'branch_id'),
      warehouse_id: requireString(obj, 'warehouse_id', 'inventory.purchase.recordWithGl'),
      supplier_id: requireString(obj, 'supplier_id', 'inventory.purchase.recordWithGl'),
      invoice_number: requireString(obj, 'invoice_number', 'inventory.purchase.recordWithGl'),
      invoice_date: optionalString(obj, 'invoice_date') ?? new Date().toISOString().slice(0, 10),
      created_by: optionalString(obj, 'created_by'),
      save_as_draft: saveAsDraft,
      cost_center_id: optionalString(obj, 'cost_center_id'),
      lines,
    };
  },
  getEntityId(_input, output) {
    return output.purchase_invoice_id;
  },
  buildOutboxEvent(_input, output) {
    if (output.docstatus === 0 || output.status === 'draft') {
      return null;
    }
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
    if (input.save_as_draft || input.cost_center_id) {
      ensureV26Schema(ctx.db);
    }
    const v26Applied = isV26SchemaApplied(ctx.db);

    const existingDup = ctx.db
      .prepare(
        'SELECT id, invoice_number, invoice_date FROM purchase_invoices WHERE supplier_id = ? AND invoice_number = ?',
      )
      .get(input.supplier_id, input.invoice_number) as unknown as
      | { id: string; invoice_number: string; invoice_date: string }
      | undefined;

    if (existingDup) {
      throw new Error(
        `duplicate_invoice: invoice ${existingDup.invoice_number} already recorded on ${existingDup.invoice_date} (id=${existingDup.id})`,
      );
    }

    const branchId = assertWarehouseBelongsToBranch(ctx.db, input.warehouse_id, input.branch_id);

    const supplierRow = ctx.db
      .prepare('SELECT id, is_active FROM suppliers WHERE id = ?')
      .get(input.supplier_id) as unknown as { id: string; is_active: number } | undefined;
    if (!supplierRow || supplierRow.is_active !== 1) {
      throw new Error(`SUPPLIER_NOT_FOUND_OR_INACTIVE: '${input.supplier_id}'`);
    }

    if (!input.save_as_draft) {
      assertInventoryPeriodOpen(ctx.db, branchId, input.invoice_date);
    }

    const resolvedCostCenterId = v26Applied
      ? input.cost_center_id
        ? validateInventoryCostCenterId(ctx.db, input.cost_center_id)
        : resolveDefaultInventoryCostCenterId(ctx.db, branchId)
      : null;

    const invoiceId = input.id ?? `pinv_${crypto.randomUUID()}`;
    const createdBy = ctx.actorId ?? input.created_by ?? 'user_owner_default';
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
        .get(line.item_id) as unknown as { id: string; conversion_to_base: number } | undefined;
      if (!itemRow) {
        throw new Error(`ITEM_NOT_FOUND: '${line.item_id}'`);
      }
      const qtyBase = line.quantity_base_units ?? line.purchase_qty * itemRow.conversion_to_base;
      if (qtyBase <= 0) {
        throw new Error(`INVALID_PURCHASE_QUANTITY: item '${line.item_id}' quantity_base_units <= 0`);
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

    const totalPiasters = subtotalPiasters + vatPiasters;

    if (input.save_as_draft) {
      ctx.db
        .prepare(
          `INSERT INTO purchase_invoices (
            id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
            subtotal_piasters, vat_piasters, total_piasters, paid_amount_piasters,
            status, journal_entry_id, idempotency_key, created_by, created_at,
            docstatus, cost_center_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'posted', NULL, ?, ?, ?, 0, ?)`,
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
          resolvedCostCenterId,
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
            invoiceId,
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
        purchase_invoice_id: invoiceId,
        supplier_id: input.supplier_id,
        invoice_number: input.invoice_number,
        subtotal_piasters: subtotalPiasters,
        vat_input_receivable_piasters: vatPiasters,
        total_piasters: totalPiasters,
        status: 'draft',
        docstatus: 0,
        cost_center_id: resolvedCostCenterId,
        journal_entry_id: null,
      };
    }

    if (v26Applied) {
      ctx.db
        .prepare(
          `INSERT INTO purchase_invoices (
            id, branch_id, warehouse_id, supplier_id, invoice_number, invoice_date,
            subtotal_piasters, vat_piasters, total_piasters, paid_amount_piasters,
            status, journal_entry_id, idempotency_key, created_by, created_at,
            docstatus, cost_center_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'posted', NULL, ?, ?, ?, 1, ?)`,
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
          resolvedCostCenterId,
        );
    } else {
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
    }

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
      const glLines: InventoryJournalLineInput[] = [];
      if (subtotalPiasters > 0) {
        glLines.push({
          system_role: 'inventory_asset',
          cost_center_id: resolvedCostCenterId,
          debit_piasters: subtotalPiasters,
          credit_piasters: 0,
          memo: `مشتريات مخزنية فاتورة ${input.invoice_number}`,
        });
      }
      if (vatPiasters > 0) {
        glLines.push({
          system_role: 'vat_input_receivable',
          cost_center_id: resolvedCostCenterId,
          debit_piasters: vatPiasters,
          credit_piasters: 0,
          memo: `ضريبة مدخلات فاتورة ${input.invoice_number}`,
        });
      }
      glLines.push({
        system_role: 'supplier_payable',
        subledger_entity_type: 'supplier',
        subledger_entity_id: input.supplier_id,
        cost_center_id: resolvedCostCenterId,
        debit_piasters: 0,
        credit_piasters: totalPiasters,
        memo: `استحقاق مورد فاتورة ${input.invoice_number}`,
      });

      const je = postBalancedInventoryJournalEntry(ctx.db, {
        branchId,
        entryDate: input.invoice_date,
        description: `فاتورة شراء ${input.invoice_number}`,
        referenceType: 'purchase_invoice',
        referenceId: invoiceId,
        idempotencyKey: `purch_gl_${ctx.idempotencyKey}`,
        createdBy,
        lines: glLines,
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
      docstatus: 1,
      cost_center_id: resolvedCostCenterId,
      journal_entry_id: journalEntryId,
    };
  },
});

// ============================================================
// 6. inventory.purchase.settleWithGl
// ============================================================
export type PurchaseSettlementAccountRole =
  | 'cash_drawer'
  | 'main_safe'
  | 'instapay'
  | 'mobile_wallet'
  | 'bank_card_pos';

export interface PurchaseSettleWithGlInput {
  purchase_invoice_id: string;
  amount_piasters: number;
  paid_from_account_role: PurchaseSettlementAccountRole;
  settlement_date?: string;
  notes?: string;
}

export interface PurchaseSettleWithGlOutput {
  settlement_id: string;
  purchase_invoice_id: string;
  supplier_id: string;
  paid_amount_piasters: number;
  remaining_payable_piasters: number;
  status: 'partially_paid' | 'paid';
  paid_from_account_role: PurchaseSettlementAccountRole;
  journal_entry_id: string;
  payment_entry_id?: string | null;
}

function generateNextPaymentEntryVoucherNumber(db: DatabaseSync, datePart: string): string {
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

const SETTLEMENT_ROLES = new Set<string>([
  'cash_drawer',
  'main_safe',
  'instapay',
  'mobile_wallet',
  'bank_card_pos',
]);

export const inventoryPurchaseSettleWithGlAction = defineAction<
  PurchaseSettleWithGlInput,
  PurchaseSettleWithGlOutput
>({
  name: 'inventory.purchase.settleWithGl',
  module: 'inventory',
  permissionCode: 'inventory.purchase.settle',
  description:
    'Atomically settles a supplier purchase invoice payable balance and posts a balanced supplier_payable GL journal entry.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'purchase_invoices',
  validate(raw) {
    const obj = asRecord(raw, 'inventory.purchase.settleWithGl');
    const amount = requireInt(obj, 'amount_piasters', 'inventory.purchase.settleWithGl');
    if (amount <= 0) {
      throw new Error('inventory.purchase.settleWithGl.amount_piasters must be > 0');
    }
    const role = requireString(obj, 'paid_from_account_role', 'inventory.purchase.settleWithGl');
    if (!SETTLEMENT_ROLES.has(role)) {
      throw new Error(`INVALID_SETTLEMENT_ACCOUNT_ROLE: '${role}'`);
    }
    return {
      purchase_invoice_id: requireString(
        obj,
        'purchase_invoice_id',
        'inventory.purchase.settleWithGl',
      ),
      amount_piasters: amount,
      paid_from_account_role: role as PurchaseSettlementAccountRole,
      settlement_date: optionalString(obj, 'settlement_date'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(input) {
    return input.purchase_invoice_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'inventory.supplier_paid',
      aggregateType: 'purchase_invoices',
      aggregateId: output.purchase_invoice_id,
      payload: {
        settlement_id: output.settlement_id,
        purchase_invoice_id: output.purchase_invoice_id,
        supplier_id: output.supplier_id,
        paid_amount_piasters: output.paid_amount_piasters,
        remaining_payable_piasters: output.remaining_payable_piasters,
        paid_from_account_role: output.paid_from_account_role,
        journal_entry_id: output.journal_entry_id,
        schema_version: 1,
      },
    };
  },
  handler(ctx, input) {
    const v26Applied = isV26SchemaApplied(ctx.db);
    const inv = v26Applied
      ? (ctx.db
          .prepare(
            `SELECT id, branch_id, supplier_id, invoice_number, total_piasters,
                    paid_amount_piasters, status, docstatus, cost_center_id
             FROM purchase_invoices
             WHERE id = ?`,
          )
          .get(input.purchase_invoice_id) as unknown as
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
          .get(input.purchase_invoice_id) as unknown as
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
      throw new Error(`PURCHASE_INVOICE_NOT_FOUND: '${input.purchase_invoice_id}'`);
    }
    if (v26Applied && inv.docstatus === 0) {
      throw new Error(
        `PURCHASE_INVOICE_NOT_SUBMITTED: cannot settle draft purchase invoice '${inv.id}'`,
      );
    }
    if (inv.status === 'reversed' || (v26Applied && inv.docstatus === 2)) {
      throw new Error(`PURCHASE_INVOICE_REVERSED: cannot settle reversed invoice '${inv.id}'`);
    }

    const remainingBefore = inv.total_piasters - inv.paid_amount_piasters;
    if (remainingBefore <= 0) {
      throw new Error(`NO_REMAINING_PAYABLE: invoice '${inv.id}' is already fully paid`);
    }
    if (input.amount_piasters > remainingBefore) {
      throw new Error(
        `SETTLEMENT_EXCEEDS_PAYABLE: amount ${input.amount_piasters} exceeds remaining payable ${remainingBefore}`,
      );
    }

    const nowIso = new Date().toISOString();
    const settlementDate = input.settlement_date ?? nowIso.slice(0, 10);
    assertInventoryPeriodOpen(ctx.db, inv.branch_id, settlementDate);

    const nextPaid = inv.paid_amount_piasters + input.amount_piasters;
    const nextStatus: 'partially_paid' | 'paid' =
      nextPaid === inv.total_piasters ? 'paid' : 'partially_paid';

    ctx.db
      .prepare('UPDATE purchase_invoices SET paid_amount_piasters = ?, status = ? WHERE id = ?')
      .run(nextPaid, nextStatus, inv.id);

    const settlementId = `stl_${crypto.randomUUID()}`;
    const settledBy = ctx.actorId ?? 'user_owner_default';
    const costCenterId = v26Applied
      ? (inv.cost_center_id ?? resolveDefaultInventoryCostCenterId(ctx.db, inv.branch_id))
      : null;

    const je = postBalancedInventoryJournalEntry(ctx.db, {
      branchId: inv.branch_id,
      entryDate: settlementDate,
      description: `سداد فاتورة مورد ${inv.invoice_number}`,
      referenceType: 'supplier_settlement',
      referenceId: inv.id,
      idempotencyKey: `stl_gl_${ctx.idempotencyKey}`,
      createdBy: settledBy,
      lines: [
        {
          system_role: 'supplier_payable',
          subledger_entity_type: 'supplier',
          subledger_entity_id: inv.supplier_id,
          cost_center_id: costCenterId,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `سداد ذمم موردين (${inv.invoice_number})`,
        },
        {
          system_role: input.paid_from_account_role,
          cost_center_id: costCenterId,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `دفع من ${input.paid_from_account_role}`,
        },
      ],
    });

    let paymentEntryId: string | null = null;
    if (v26Applied) {
      paymentEntryId = `pe_${settlementId}`;
      const voucherNumber = generateNextPaymentEntryVoucherNumber(ctx.db, settlementDate);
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
          input.notes ?? `سداد فاتورة مورد ${inv.invoice_number}`,
          `pe_stl:${ctx.idempotencyKey}`,
          settledBy,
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

    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        `supplier_settlement:${settlementId}`,
        inv.branch_id,
        JSON.stringify({
          settlement_id: settlementId,
          payment_entry_id: paymentEntryId,
          purchase_invoice_id: inv.id,
          supplier_id: inv.supplier_id,
          invoice_number: inv.invoice_number,
          amount_piasters: input.amount_piasters,
          paid_from_account_role: input.paid_from_account_role,
          journal_entry_id: je.journal_entry_id,
          settlement_date: settlementDate,
          notes: input.notes ?? null,
          settled_by: settledBy,
          created_at: nowIso,
        }),
        nowIso,
      );

    return {
      settlement_id: settlementId,
      purchase_invoice_id: inv.id,
      supplier_id: inv.supplier_id,
      paid_amount_piasters: nextPaid,
      remaining_payable_piasters: inv.total_piasters - nextPaid,
      status: nextStatus,
      paid_from_account_role: input.paid_from_account_role,
      journal_entry_id: je.journal_entry_id,
      payment_entry_id: paymentEntryId,
    };
  },
});
