import { resolveBranchTaxPolicy } from '@nexcore/accounting';
import { defineAction } from '@nexcore/core';
import {
  asRecord,
  getDefaultPrepWarehouseId,
  optionalBoolBit,
  optionalString,
  recalculateOrderTotals,
  requireInt,
  requireManagerOrOwner,
  requireString,
  verifyUserPin,
} from '../helpers.js';

export interface BarcodeLookupInput {
  code: string;
  branch_id: string;
  warehouse_id?: string;
}

export interface BarcodeLookupOutput {
  found: boolean;
  item: {
    id: string;
    sku: string;
    barcode: string | null;
    name: string;
    category_id: string;
    item_type: string;
    base_unit: string;
    sale_price_piasters: number;
    avg_cost_milli_piasters: number;
    vat_applicable: number;
    reorder_level_base_units: number;
    warehouse_id: string;
    on_hand_base_units: number;
    is_available: boolean;
    is_low_stock: boolean;
  } | null;
}

export interface OverrideItemPriceInput {
  order_id: string;
  order_item_id: string;
  new_unit_price_piasters: number;
  reason: string;
  approved_by?: string;
  approver_pin?: string;
  allow_below_cost?: boolean;
}

export interface OverrideItemPriceOutput {
  order_id: string;
  order_item_id: string;
  previous_unit_price_piasters: number;
  new_unit_price_piasters: number;
  unit_cost_piasters: number;
  approved_by: string;
  total_piasters: number;
}

export const posItemLookupByBarcodeAction = defineAction<BarcodeLookupInput, BarcodeLookupOutput>({
  name: 'pos.item.lookupByBarcode',
  module: 'pos',
  permissionCode: 'pos.order.read',
  description:
    'Fast retail POS lookup by exact barcode or SKU returning branch stock on hand and availability status.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'item',
  validate(raw) {
    const obj = asRecord(raw, 'pos.item.lookupByBarcode');
    return {
      code: requireString(obj, 'code', 'pos.item.lookupByBarcode'),
      branch_id: requireString(obj, 'branch_id', 'pos.item.lookupByBarcode'),
      warehouse_id: optionalString(obj, 'warehouse_id'),
    };
  },
  handler(ctx, input) {
    const item = ctx.db
      .prepare(
        `SELECT id, sku, barcode, name, category_id, item_type, base_unit,
                sale_price_piasters, avg_cost_milli_piasters, vat_applicable,
                reorder_level_base_units
         FROM items
         WHERE is_active = 1 AND (barcode = ? OR sku = ?)
         LIMIT 1`,
      )
      .get(input.code, input.code) as unknown as
      | {
          id: string;
          sku: string;
          barcode: string | null;
          name: string;
          category_id: string;
          item_type: string;
          base_unit: string;
          sale_price_piasters: number;
          avg_cost_milli_piasters: number;
          vat_applicable: number;
          reorder_level_base_units: number;
        }
      | undefined;

    if (!item) {
      return { found: false, item: null };
    }

    const warehouseId = input.warehouse_id ?? getDefaultPrepWarehouseId(ctx.db, input.branch_id);
    const stockRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty
         FROM stock_movements
         WHERE warehouse_id = ? AND item_id = ?`,
      )
      .get(warehouseId, item.id) as unknown as { qty: number } | undefined;
    const onHand = Number(stockRow?.qty ?? 0);

    const availRow = ctx.db
      .prepare('SELECT is_available FROM item_availability WHERE item_id = ? AND branch_id = ?')
      .get(item.id, input.branch_id) as unknown as { is_available: number } | undefined;
    const isAvailable = availRow ? availRow.is_available === 1 : true;
    const isLowStock =
      item.reorder_level_base_units > 0 && onHand <= item.reorder_level_base_units;

    return {
      found: true,
      item: {
        ...item,
        warehouse_id: warehouseId,
        on_hand_base_units: onHand,
        is_available: isAvailable,
        is_low_stock: isLowStock,
      },
    };
  },
});

export const posOrderOverrideItemPriceAction = defineAction<
  OverrideItemPriceInput,
  OverrideItemPriceOutput
>({
  name: 'pos.order.overrideItemPrice',
  module: 'pos',
  permissionCode: 'pos.order.discount',
  description:
    'Enforces retail price lock & below-cost guard: blocks manual cashier price changes and below-cost overrides without verified Manager/Owner PIN.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.overrideItemPrice');
    const newPrice = requireInt(obj, 'new_unit_price_piasters', 'pos.order.overrideItemPrice');
    if (newPrice < 0) {
      throw new Error('pos.order.overrideItemPrice.new_unit_price_piasters must be >= 0');
    }
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.overrideItemPrice'),
      order_item_id: requireString(obj, 'order_item_id', 'pos.order.overrideItemPrice'),
      new_unit_price_piasters: newPrice,
      reason: requireString(obj, 'reason', 'pos.order.overrideItemPrice'),
      approved_by: optionalString(obj, 'approved_by'),
      approver_pin: optionalString(obj, 'approver_pin'),
      allow_below_cost: optionalBoolBit(obj, 'allow_below_cost', 0) === 1,
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  handler(ctx, input) {
    const order = ctx.db
      .prepare('SELECT id, branch_id, status FROM orders WHERE id = ?')
      .get(input.order_id) as unknown as { id: string; branch_id: string; status: string } | undefined;
    if (!order) {
      throw new Error(`ORDER_NOT_FOUND: '${input.order_id}'`);
    }
    if (order.status !== 'open' && order.status !== 'on_hold') {
      throw new Error(
        `ORDER_NOT_EDITABLE: cannot override price on order '${order.id}' with status '${order.status}'`,
      );
    }

    const line = ctx.db
      .prepare(
        `SELECT oi.id, oi.order_id, oi.item_id, oi.quantity, oi.unit_price_piasters,
                oi.modifiers_total_piasters, oi.voided_at, oi.vat_applicable, oi.tax_rate_bps,
                oi.tax_policy_id, oi.line_food_cost_milli_piasters, i.avg_cost_milli_piasters
         FROM order_items oi
         JOIN items i ON i.id = oi.item_id
         WHERE oi.id = ? AND oi.order_id = ?`,
      )
      .get(input.order_item_id, input.order_id) as unknown as
      | {
          id: string;
          order_id: string;
          item_id: string;
          quantity: number;
          unit_price_piasters: number;
          modifiers_total_piasters: number;
          voided_at: string | null;
          vat_applicable: 0 | 1;
          tax_rate_bps: number;
          tax_policy_id: string;
          line_food_cost_milli_piasters: number;
          avg_cost_milli_piasters: number;
        }
      | undefined;

    if (!line || line.voided_at !== null) {
      throw new Error(`ORDER_ITEM_NOT_FOUND_OR_VOIDED: '${input.order_item_id}'`);
    }

    const actorUserId = ctx.actorId ?? 'user_owner_default';
    const actorRow = ctx.db
      .prepare(
        `SELECT u.id, r.code AS role_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1`,
      )
      .get(actorUserId) as unknown as { id: string; role_code: string } | undefined;
    if (!actorRow) {
      throw new Error(`ACTOR_USER_NOT_FOUND_OR_INACTIVE: '${actorUserId}'`);
    }

    const actorIsManagerOrOwner =
      actorRow.role_code === 'owner' || actorRow.role_code === 'manager';
    const approverId =
      input.approved_by ?? ctx.overrideByUserId ?? (actorIsManagerOrOwner ? actorRow.id : null);

    // Price Lock: Cashiers can NEVER edit item unit price without Manager/Owner approval + PIN
    if (!approverId) {
      throw new Error(
        `PRICE_LOCK_VIOLATION: role '${actorRow.role_code}' cannot override unit price without Manager/Owner PIN approval`,
      );
    }

    requireManagerOrOwner(ctx.db, approverId, 'pos.order.overrideItemPrice');

    const unitCostMilli =
      line.avg_cost_milli_piasters > 0
        ? line.avg_cost_milli_piasters
        : Math.round(line.line_food_cost_milli_piasters / line.quantity);
    const unitCostPiasters = Math.round(unitCostMilli / 1000);
    const linePolicy = resolveBranchTaxPolicy(ctx.db, order.branch_id, line.tax_policy_id);
    const exVatNewUnitPricePiasters =
      linePolicy.price_includes_tax === 1 && line.vat_applicable === 1 && line.tax_rate_bps > 0
        ? Math.round((input.new_unit_price_piasters * 10000) / (10000 + line.tax_rate_bps))
        : input.new_unit_price_piasters;
    const isBelowCost = unitCostPiasters > 0 && exVatNewUnitPricePiasters < unitCostPiasters;

    if (isBelowCost && !input.allow_below_cost) {
      throw new Error(
        `BELOW_COST_PRICE_BLOCKED: new unit price ${input.new_unit_price_piasters} (ex-VAT net ${exVatNewUnitPricePiasters}) is below item cost ${unitCostPiasters}; explicit allow_below_cost with Manager/Owner PIN required`,
      );
    }

    // Always verify PIN when an external approver is used OR when selling below cost
    if ((!actorIsManagerOrOwner || isBelowCost) && ctx.overrideByUserId !== approverId) {
      if (!input.approver_pin) {
        throw new Error(
          'MANAGER_PIN_REQUIRED: approver_pin must be verified for price override or below-cost sale',
        );
      }
      verifyUserPin(ctx.db, approverId, input.approver_pin);
    }

    // order_items.modifiers_total_piasters is already pre-multiplied by line.quantity
    const newLineTotal =
      input.new_unit_price_piasters * line.quantity + line.modifiers_total_piasters;

    ctx.db
      .prepare(
        `UPDATE order_items
         SET unit_price_piasters = ?, line_total_piasters = ?
         WHERE id = ?`,
      )
      .run(input.new_unit_price_piasters, newLineTotal, line.id);

    const updated = recalculateOrderTotals(ctx.db, order.id);

    return {
      order_id: order.id,
      order_item_id: line.id,
      previous_unit_price_piasters: line.unit_price_piasters,
      new_unit_price_piasters: input.new_unit_price_piasters,
      unit_cost_piasters: unitCostPiasters,
      approved_by: approverId,
      total_piasters: updated.total_piasters,
    };
  },
});
