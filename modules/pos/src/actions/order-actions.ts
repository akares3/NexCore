import type { DatabaseSync } from 'node:sqlite';
import {
  applyInvoiceCashRounding,
  getRevenueSystemRoleForOrderType,
  postBalancedJournalEntry,
  resolveBranchTaxPolicy,
  verifyAccountingChartIntegrity,
  type OrderChannelType,
} from '@nexcore/accounting';
import {
  assertOwnerOrDelegatedCapability,
  defineAction,
  readBranchShiftControls,
} from '@nexcore/core';
import {
  calculateRecipeCostAndRequirements,
  deductOrderRecipeStock,
  getWarehouseItemCost,
  rebuildItemCostProjection,
} from '@nexcore/inventory';
import {
  asRecord,
  deriveVoidStage,
  generateNextOrderNumber,
  getDefaultPrepWarehouseId,
  newId,
  optionalBoolBit,
  optionalInt,
  optionalString,
  parseArrayInput,
  paymentMethodToAccountRole,
  recalculateOrderTotals,
  requireBit,
  requireInt,
  requireManagerOrOwner,
  requireString,
  todayIsoDate,
  verifyUserPin,
  type PaymentMethod,
} from '../helpers.js';

interface OrderRow {
  id: string;
  branch_id: string;
  device_id: string;
  shift_id: string;
  closed_in_shift_id: string | null;
  tax_policy_id: string;
  order_number: string;
  order_type: OrderChannelType;
  status: string;
  customer_id: string | null;
  table_id: string | null;
  courier_user_id: string | null;
  delivery_status: string | null;
  delivery_fee_piasters: number;
  subtotal_piasters: number;
  discount_piasters: number;
  service_charge_piasters: number;
  tax_piasters: number;
  total_piasters: number;
  rounding_piasters: number;
  tip_piasters: number;
  paid_piasters: number;
  amount_due_piasters: number;
  calculated_food_cost_piasters: number;
}

function getOrderOrThrow(db: DatabaseSync, orderId: string): OrderRow {
  const row = db
    .prepare(
      `SELECT id, branch_id, device_id, shift_id, closed_in_shift_id, tax_policy_id,
              order_number, order_type, status, customer_id, table_id, courier_user_id, delivery_status,
              delivery_fee_piasters, subtotal_piasters, discount_piasters,
              service_charge_piasters, tax_piasters, total_piasters, rounding_piasters,
              tip_piasters, paid_piasters, amount_due_piasters, calculated_food_cost_piasters
       FROM orders
       WHERE id = ?`,
    )
    .get(orderId) as OrderRow | undefined;
  if (!row) {
    throw new Error(`ORDER_NOT_FOUND: '${orderId}'`);
  }
    return row;
}

function fireKdsPrepStations(
  db: DatabaseSync,
  params: {
    order: OrderRow;
    roundNumber: number;
    tableCode: string | null;
    lines: Array<{
      id: string;
      name: string;
      quantity: number;
      prep_station: 'bar' | 'kitchen' | 'none';
      notes?: string | null;
      modifiers?: string[];
    }>;
    actorId: string;
    idempotencyKey: string;
    nowIso: string;
    sourcePrintJobId?: string | null;
    reason?: string;
    supersededTicketIds?: string[];
  },
): { ticketIds: string[]; printJobId: string | null; firedCount: number } {
  const byStation = new Map<
    'bar' | 'kitchen',
    Array<{
      order_item_id: string;
      name: string;
      quantity: number;
      notes?: string;
      modifiers?: string[];
    }>
  >();

  let firedCount = 0;
  for (const line of params.lines) {
    if (line.prep_station !== 'bar' && line.prep_station !== 'kitchen') {
      continue;
    }
    firedCount += 1;
    const bucket = byStation.get(line.prep_station) ?? [];
    bucket.push({
      order_item_id: line.id,
      name: line.name,
      quantity: line.quantity,
      ...(line.notes ? { notes: line.notes } : {}),
      ...(line.modifiers && line.modifiers.length > 0 ? { modifiers: line.modifiers } : {}),
    });
    byStation.set(line.prep_station, bucket);

    db.prepare('UPDATE order_items SET sent_to_prep = 1, round_number = ? WHERE id = ?').run(
      params.roundNumber,
      line.id,
    );
  }

  const ticketIds: string[] = [];
  const stationsSummary: Array<{
    station: 'bar' | 'kitchen';
    ticket_id: string;
    items: Array<{
      order_item_id: string;
      name: string;
      quantity: number;
      notes?: string;
      modifiers?: string[];
    }>;
  }> = [];
  const allItems: Array<{
    order_item_id: string;
    name: string;
    quantity: number;
    station: 'bar' | 'kitchen';
    notes?: string;
    modifiers?: string[];
  }> = [];

  for (const [station, itemsForStation] of byStation.entries()) {
    const ticketId = newId('ktk');
    db.prepare(
      `INSERT INTO kds_tickets (
        id, order_id, order_number, round_number, order_type, table_code,
        station, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
    ).run(
      ticketId,
      params.order.id,
      params.order.order_number,
      params.roundNumber,
      params.order.order_type,
      params.tableCode,
      station,
      params.nowIso,
    );

    for (const item of itemsForStation) {
      db.prepare(
        `INSERT INTO kds_ticket_items (
          id, ticket_id, order_item_id, station, status, fired_at
        ) VALUES (?, ?, ?, ?, 'queued', ?)`,
      ).run(newId('kti'), ticketId, item.order_item_id, station, params.nowIso);
      allItems.push({
        order_item_id: item.order_item_id,
        name: item.name,
        quantity: item.quantity,
        station,
        ...(item.notes ? { notes: item.notes } : {}),
        ...(item.modifiers && item.modifiers.length > 0 ? { modifiers: item.modifiers } : {}),
      });
    }

    ticketIds.push(ticketId);
    stationsSummary.push({ station, ticket_id: ticketId, items: itemsForStation });
  }

  if (ticketIds.length === 0) {
    return { ticketIds, printJobId: null, firedCount };
  }

  const printJobId = newId('prt');
  db.prepare(
    `INSERT INTO print_jobs (
      id, order_id, ticket_id, round_number, printer_name, document_type,
      payload_json, status, source_print_job_id, idempotency_key, created_by, created_at
    ) VALUES (?, ?, ?, ?, 'prep_printer_1', 'prep_ticket', ?, 'queued', ?, ?, ?, ?)`,
  ).run(
    printJobId,
    params.order.id,
    ticketIds[0] ?? null,
    params.roundNumber,
    JSON.stringify({
      order_id: params.order.id,
      order_number: params.order.order_number,
      table_code: params.tableCode,
      round_number: params.roundNumber,
      station: stationsSummary[0]?.station ?? 'kitchen',
      ticket_id: ticketIds[0] ?? null,
      ticket_ids: ticketIds,
      items: allItems,
      stations: stationsSummary,
      ...(params.reason ? { reason: params.reason } : {}),
      ...(params.supersededTicketIds ? { superseded_ticket_ids: params.supersededTicketIds } : {}),
    }),
    params.sourcePrintJobId ?? null,
    params.idempotencyKey,
    params.actorId,
    params.nowIso,
  );

  return { ticketIds, printJobId, firedCount };
}

function nextOrderRoundNumber(db: DatabaseSync, orderId: string): number {
  const kdsMax = Number(
    (
      db
        .prepare('SELECT COALESCE(MAX(round_number), 0) AS r FROM kds_tickets WHERE order_id = ?')
        .get(orderId) as { r: number } | undefined
    )?.r ?? 0,
  );
  const printMax = Number(
    (
      db
        .prepare(
          `SELECT COALESCE(MAX(round_number), 0) AS r
           FROM print_jobs
           WHERE order_id = ? AND document_type = 'prep_ticket'`,
        )
        .get(orderId) as { r: number } | undefined
    )?.r ?? 0,
  );
  return Math.max(kdsMax, printMax) + 1;
}

function resolveSplitDiscountAllocation(
  totalDiscount: number,
  weights: number[],
): number[] {
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (totalDiscount <= 0 || totalWeight <= 0) {
    return weights.map(() => 0);
  }
  let rem = totalDiscount;
  return weights.map((w, idx) => {
    if (idx === weights.length - 1) return rem;
    const alloc = Math.min(rem, Math.round((totalDiscount * w) / totalWeight));
    rem -= alloc;
    return alloc;
  });
}

// ============================================================
// #52 pos.order.create
// ============================================================
export interface OrderCreateInput {
  branch_id: string;
  shift_id: string;
  order_type: OrderChannelType;
  table_id?: string;
  device_id?: string;
  delivery_fee_piasters?: number;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  delivery_address?: string;
  aggregator_name?: string;
}

export interface OrderCreateOutput {
  order_id: string;
  order_number: string;
  branch_id: string;
  shift_id: string;
  tax_policy_id: string;
  order_type: OrderChannelType;
  status: 'open';
  table_id: string | null;
}

export const posOrderCreateAction = defineAction<OrderCreateInput, OrderCreateOutput>({
  name: 'pos.order.create',
  module: 'pos',
  permissionCode: 'pos.order.create',
  description: 'Open a new POS order pinned to the shift tax policy',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.create');
    const orderType = requireString(obj, 'order_type', 'pos.order.create');
    if (
      orderType !== 'dine_in' &&
      orderType !== 'takeaway' &&
      orderType !== 'delivery' &&
      orderType !== 'aggregator'
    ) {
      throw new Error(`Invalid order_type: '${orderType}'`);
    }
    const deliveryFee = optionalInt(obj, 'delivery_fee_piasters') ?? 0;
    if (deliveryFee < 0) {
      throw new Error('delivery_fee_piasters must be >= 0');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'pos.order.create'),
      shift_id: requireString(obj, 'shift_id', 'pos.order.create'),
      order_type: orderType,
      table_id: optionalString(obj, 'table_id'),
      device_id: optionalString(obj, 'device_id'),
      delivery_fee_piasters: deliveryFee,
      customer_id: optionalString(obj, 'customer_id'),
      customer_name: optionalString(obj, 'customer_name'),
      customer_phone: optionalString(obj, 'customer_phone'),
      delivery_address: optionalString(obj, 'delivery_address'),
      aggregator_name: optionalString(obj, 'aggregator_name'),
    };
  },
  getEntityId(_input, output) {
    return output.order_id;
  },
  handler(ctx, input) {
    const shift = ctx.db
      .prepare(
        `SELECT id, branch_id, device_id, tax_policy_id, cashier_user_id, status
         FROM shifts
         WHERE id = ?`,
      )
      .get(input.shift_id) as
      | {
          id: string;
          branch_id: string;
          device_id: string;
          tax_policy_id: string;
          cashier_user_id: string;
          status: string;
        }
      | undefined;

    if (!shift || shift.branch_id !== input.branch_id) {
      throw new Error(`SHIFT_NOT_FOUND_IN_BRANCH: '${input.shift_id}'`);
    }
    if (shift.status !== 'open') {
      throw new Error(`SHIFT_NOT_OPEN: '${shift.id}' has status '${shift.status}'`);
    }

    if (input.table_id) {
      const table = ctx.db
        .prepare('SELECT id, branch_id FROM dining_tables WHERE id = ?')
        .get(input.table_id) as { id: string; branch_id: string } | undefined;
      if (!table || table.branch_id !== input.branch_id) {
        throw new Error(`TABLE_NOT_FOUND_IN_BRANCH: '${input.table_id}'`);
      }
    }

    let resolvedCustomerName = input.customer_name ?? null;
    let resolvedCustomerPhone = input.customer_phone ?? null;
    if (input.customer_id) {
      const cust = ctx.db
        .prepare('SELECT id, name, phone_display FROM customers WHERE id = ?')
        .get(input.customer_id) as unknown as
        | { id: string; name: string; phone_display: string }
        | undefined;
      if (!cust) {
        throw new Error(`CUSTOMER_NOT_FOUND: '${input.customer_id}'`);
      }
      resolvedCustomerName = resolvedCustomerName ?? cust.name;
      resolvedCustomerPhone = resolvedCustomerPhone ?? cust.phone_display;
    }

    const orderId = newId('ord');
    const orderNumber = generateNextOrderNumber(ctx.db);
    const createdAt = new Date().toISOString();
    const deliveryFee = input.delivery_fee_piasters ?? 0;

    ctx.db
      .prepare(
        `INSERT INTO orders (
          id, branch_id, device_id, shift_id, tax_policy_id, order_number,
          order_type, status, table_id, customer_id, delivery_fee_piasters,
          customer_name, customer_phone, delivery_address, aggregator_name,
          subtotal_piasters, total_piasters, amount_due_piasters,
          idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )
      .run(
        orderId,
        input.branch_id,
        input.device_id ?? shift.device_id,
        shift.id,
        shift.tax_policy_id,
        orderNumber,
        input.order_type,
        input.table_id ?? null,
        input.customer_id ?? null,
        deliveryFee,
        resolvedCustomerName,
        resolvedCustomerPhone,
        input.delivery_address ?? null,
        input.aggregator_name ?? null,
        deliveryFee,
        deliveryFee,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? shift.cashier_user_id,
        createdAt,
      );

    if (input.table_id) {
      ctx.db
        .prepare("UPDATE dining_tables SET status = 'occupied', current_order_id = ? WHERE id = ?")
        .run(orderId, input.table_id);
    }

    return {
      order_id: orderId,
      order_number: orderNumber,
      branch_id: input.branch_id,
      shift_id: shift.id,
      tax_policy_id: shift.tax_policy_id,
      order_type: input.order_type,
      status: 'open',
      table_id: input.table_id ?? null,
    };
  },
});

// ============================================================
// #53 pos.order.addItems
// ============================================================
export interface OrderAddItemInput {
  item_id: string;
  variant_id?: string;
  quantity: number;
  unit_price_piasters?: number;
  modifier_ids?: string[];
  notes?: string;
}

export interface OrderAddItemsInput {
  order_id: string;
  items: OrderAddItemInput[];
}

export interface OrderAddItemsOutput {
  order_id: string;
  added_order_item_ids: string[];
  subtotal_piasters: number;
  service_charge_piasters: number;
  tax_piasters: number;
  total_piasters: number;
  amount_due_piasters: number;
}

export const posOrderAddItemsAction = defineAction<OrderAddItemsInput, OrderAddItemsOutput>({
  name: 'pos.order.addItems',
  module: 'pos',
  permissionCode: 'pos.order.edit',
  description: 'Add order items with 86 check, positive quantity check, and tax policy snapshot',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.addItems');
    const rawItems = parseArrayInput(obj['items'], 'items', 'pos.order.addItems');
    if (rawItems.length === 0) {
      throw new Error('pos.order.addItems.items must not be empty');
    }

    const items: OrderAddItemInput[] = rawItems.map((entry, idx) => {
      const rec = asRecord(entry, `pos.order.addItems.items[${idx}]`);
      const qty = requireInt(rec, 'quantity', `pos.order.addItems.items[${idx}]`);
      if (qty <= 0) {
        throw new Error(`NEGATIVE_OR_ZERO_QUANTITY_FORBIDDEN: item[${idx}] quantity must be > 0`);
      }
      const modRaw = rec['modifier_ids'];
      const modifierIds =
        modRaw === undefined
          ? undefined
          : parseArrayInput(modRaw, 'modifier_ids', `items[${idx}]`).map((m, mi) => {
              if (typeof m !== 'string' || m.trim() === '') {
                throw new Error(`items[${idx}].modifier_ids[${mi}] must be a non-empty string`);
              }
              return m.trim();
            });
      const unitPrice = optionalInt(rec, 'unit_price_piasters');
      if (unitPrice !== undefined && unitPrice < 0) {
        throw new Error(`items[${idx}].unit_price_piasters must be >= 0`);
      }
      return {
        item_id: requireString(rec, 'item_id', `pos.order.addItems.items[${idx}]`),
        variant_id: optionalString(rec, 'variant_id'),
        quantity: qty,
        unit_price_piasters: unitPrice,
        modifier_ids: modifierIds,
        notes: optionalString(rec, 'notes'),
      };
    });

    return {
      order_id: requireString(obj, 'order_id', 'pos.order.addItems'),
      items,
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  handler(ctx, input) {
    const order = getOrderOrThrow(ctx.db, input.order_id);
    const hasPendingReview = Boolean(
      ctx.db.prepare('SELECT key FROM settings WHERE key = ?').get(`order_payment_review:${order.id}`),
    );
    if (
      hasPendingReview ||
      order.status === 'partially_paid' ||
      order.status === 'split_parent' ||
      order.status === 'merged' ||
      order.status === 'completed' ||
      order.status === 'refunded' ||
      order.status.startsWith('voided')
    ) {
      throw new Error(`ORDER_NOT_EDITABLE: '${order.id}' has status '${order.status}'`);
    }

    const snapPolicy = resolveBranchTaxPolicy(ctx.db, order.branch_id, order.tax_policy_id);
    const roundNumber = nextOrderRoundNumber(ctx.db, order.id);
    const addedIds: string[] = [];

    for (const lineInput of input.items) {
      const itemRow = ctx.db
        .prepare(
          `SELECT id, name, item_type, avg_cost_milli_piasters, sale_price_piasters,
                  vat_applicable, is_active
           FROM items
           WHERE id = ?`,
        )
        .get(lineInput.item_id) as
        | {
            id: string;
            name: string;
            item_type: string;
            avg_cost_milli_piasters: number;
            sale_price_piasters: number;
            vat_applicable: 0 | 1;
            is_active: 0 | 1;
          }
        | undefined;

      if (!itemRow || itemRow.is_active !== 1) {
        throw new Error(`ITEM_NOT_FOUND_OR_INACTIVE: '${lineInput.item_id}'`);
      }

      const avail = ctx.db
        .prepare(
          `SELECT is_available, reason
           FROM item_availability
           WHERE item_id = ? AND branch_id = ?`,
        )
        .get(itemRow.id, order.branch_id) as { is_available: number; reason: string | null } | undefined;

      if (avail && avail.is_available === 0) {
        throw new Error(
          `ITEM_OUT_OF_STOCK_86: item '${itemRow.id}' (${itemRow.name}) is unavailable (${avail.reason ?? '86'})`,
        );
      }

      let variantDelta = 0;
      let variantNameKey = 'default';
      if (lineInput.variant_id) {
        const variantRow = ctx.db
          .prepare('SELECT id, name, price_delta_piasters FROM item_variants WHERE id = ? AND item_id = ?')
          .get(lineInput.variant_id, itemRow.id) as
          | { id: string; name: string; price_delta_piasters: number }
          | undefined;
        if (!variantRow) {
          throw new Error(`VARIANT_NOT_FOUND: '${lineInput.variant_id}'`);
        }
        variantDelta = variantRow.price_delta_piasters;
        variantNameKey = variantRow.name;
      }

      let modifiersUnitTotal = 0;
      const modifierRecords: Array<{ id: string; price_piasters: number }> = [];
      for (const modId of lineInput.modifier_ids ?? []) {
        const modRow = ctx.db
          .prepare('SELECT id, price_piasters FROM modifiers WHERE id = ?')
          .get(modId) as { id: string; price_piasters: number } | undefined;
        if (!modRow) {
          throw new Error(`MODIFIER_NOT_FOUND: '${modId}'`);
        }
        modifiersUnitTotal += modRow.price_piasters;
        modifierRecords.push({ id: modRow.id, price_piasters: modRow.price_piasters });
      }

      const catalogUnitPrice = itemRow.sale_price_piasters + variantDelta;
      if (
        lineInput.unit_price_piasters !== undefined &&
        lineInput.unit_price_piasters !== catalogUnitPrice
      ) {
        throw new Error(
          `PRICE_LOCK_VIOLATION: pos.order.addItems cannot override catalog unit price (${catalogUnitPrice}); use pos.order.overrideItemPrice with Manager/Owner PIN`,
        );
      }
      const unitPrice = catalogUnitPrice;
      const lineTotal = (unitPrice + modifiersUnitTotal) * lineInput.quantity;

      if (itemRow.item_type === 'raw_ingredient' && itemRow.sale_price_piasters <= 0) {
        throw new Error(
          `RAW_INGREDIENT_NOT_SELLABLE: item '${itemRow.id}' (${itemRow.name}) has no sale price`,
        );
      }

      const prepWhRow = ctx.db
        .prepare(
          `SELECT id
           FROM warehouses
           WHERE branch_id = ? AND is_active = 1
           ORDER BY is_default_prep_warehouse DESC, created_at ASC
           LIMIT 1`,
        )
        .get(order.branch_id) as { id: string } | undefined;
      const warehouseUnitCostMilli = prepWhRow
        ? getWarehouseItemCost(ctx.db, prepWhRow.id, itemRow.id).avgCostMilliPiasters
        : itemRow.avg_cost_milli_piasters;

      let lineFoodCostMilli = warehouseUnitCostMilli * lineInput.quantity;
      if (itemRow.item_type === 'recipe_item') {
        const hasRecipe = ctx.db
          .prepare('SELECT id FROM recipes WHERE parent_item_id = ? LIMIT 1')
          .get(itemRow.id);
        if (!hasRecipe) {
          throw new Error(
            `RECIPE_MISSING: recipe_item '${itemRow.id}' (${itemRow.name}) has no configured recipe`,
          );
        }
        const fallbackRow = ctx.db
          .prepare(
            `SELECT variant_key
             FROM recipes
             WHERE parent_item_id = ?
             ORDER BY CASE WHEN variant_key IN ('BASE', 'default') THEN 0 ELSE 1 END, rowid ASC
             LIMIT 1`,
          )
          .get(itemRow.id) as { variant_key: string } | undefined;
        const variantKey =
          ctx.db
            .prepare('SELECT id FROM recipes WHERE parent_item_id = ? AND variant_key = ? LIMIT 1')
            .get(itemRow.id, variantNameKey) !== undefined
            ? variantNameKey
            : (fallbackRow?.variant_key ?? 'BASE');
        const recipeCalc = calculateRecipeCostAndRequirements(
          ctx.db,
          itemRow.id,
          lineInput.quantity,
          variantKey,
          lineInput.modifier_ids ?? [],
          prepWhRow?.id,
        );
        lineFoodCostMilli = Math.round(recipeCalc.totalExactCostMilliPiasters);
      }

      const orderItemId = newId('oi');
      ctx.db
        .prepare(
          `INSERT INTO order_items (
            id, order_id, item_id, variant_id, quantity,
            unit_price_piasters, modifiers_total_piasters, line_total_piasters,
            vat_applicable, tax_rate_bps, tax_policy_id,
            line_tax_piasters, line_service_piasters, line_food_cost_milli_piasters,
            notes, round_number, sent_to_prep
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, 0)`,
        )
        .run(
          orderItemId,
          order.id,
          itemRow.id,
          lineInput.variant_id ?? null,
          lineInput.quantity,
          unitPrice,
          modifiersUnitTotal * lineInput.quantity,
          lineTotal,
          itemRow.vat_applicable,
          snapPolicy.tax_rate_bps,
          snapPolicy.id,
          lineFoodCostMilli,
          lineInput.notes ?? null,
          roundNumber,
        );

      for (const mod of modifierRecords) {
        ctx.db
          .prepare(
            `INSERT INTO order_item_modifiers (id, order_item_id, modifier_id, price_piasters)
             VALUES (?, ?, ?, ?)`,
          )
          .run(newId('oim'), orderItemId, mod.id, mod.price_piasters);
      }

      addedIds.push(orderItemId);
    }

    const totals = recalculateOrderTotals(ctx.db, order.id);

    return {
      order_id: order.id,
      added_order_item_ids: addedIds,
      subtotal_piasters: totals.subtotal_piasters,
      service_charge_piasters: totals.service_charge_piasters,
      tax_piasters: totals.tax_piasters,
      total_piasters: totals.total_piasters,
      amount_due_piasters: totals.amount_due_piasters,
    };
  },
});

// ============================================================
// #54 pos.order.fireItems
// ============================================================
export interface OrderFireItemsInput {
  order_id: string;
  order_item_ids: string[];
}

export interface OrderFireItemsOutput {
  order_id: string;
  shift_id: string;
  round_number: number;
  fired_item_count: number;
  ticket_ids: string[];
  print_job_id: string | null;
}

export const posOrderFireItemsAction = defineAction<OrderFireItemsInput, OrderFireItemsOutput>({
  name: 'pos.order.fireItems',
  module: 'pos',
  permissionCode: 'pos.order.fire',
  description: 'Fire selected order items to bar/kitchen KDS tickets and queue prep print job',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.fireItems');
    const rawIds = parseArrayInput(obj['order_item_ids'], 'order_item_ids', 'pos.order.fireItems');
    if (rawIds.length === 0) {
      throw new Error('pos.order.fireItems.order_item_ids must not be empty');
    }
    const orderItemIds = rawIds.map((val, idx) => {
      if (typeof val !== 'string' || val.trim() === '') {
        throw new Error(`order_item_ids[${idx}] must be a non-empty string`);
      }
      return val.trim();
    });
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.fireItems'),
      order_item_ids: orderItemIds,
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.order.items_fired',
      aggregateType: 'order',
      aggregateId: output.order_id,
      shiftId: output.shift_id,
      payload: {
        order_id: output.order_id,
        round_number: output.round_number,
        ticket_ids: output.ticket_ids,
      },
    };
  },
  handler(ctx, input) {
    const order = getOrderOrThrow(ctx.db, input.order_id);
    const roundNumber = nextOrderRoundNumber(ctx.db, order.id);
    const nowIso = new Date().toISOString();

    let tableCode: string | null = null;
    if (order.table_id) {
      const tRow = ctx.db
        .prepare('SELECT table_code FROM dining_tables WHERE id = ?')
        .get(order.table_id) as { table_code: string } | undefined;
      tableCode = tRow?.table_code ?? null;
    }

    const fetchedLines: Array<{
      id: string;
      name: string;
      quantity: number;
      prep_station: 'bar' | 'kitchen' | 'none';
      notes: string | null;
      modifiers: string[];
    }> = [];

    const modStmt = ctx.db.prepare(
      `SELECT m.name
       FROM order_item_modifiers oim
       JOIN modifiers m ON m.id = oim.modifier_id
       WHERE oim.order_item_id = ?
       ORDER BY oim.rowid ASC`,
    );

    for (const orderItemId of input.order_item_ids) {
      const line = ctx.db
        .prepare(
          `SELECT oi.id, oi.order_id, oi.voided_at, oi.quantity, oi.notes, i.name, i.prep_station
           FROM order_items oi
           JOIN items i ON i.id = oi.item_id
           WHERE oi.id = ? AND oi.order_id = ?`,
        )
        .get(orderItemId, order.id) as
        | {
            id: string;
            order_id: string;
            voided_at: string | null;
            quantity: number;
            notes: string | null;
            name: string;
            prep_station: 'bar' | 'kitchen' | 'none';
          }
        | undefined;

      if (!line || line.voided_at !== null) {
        throw new Error(`FIRE_ITEM_INVALID_OR_VOIDED: '${orderItemId}'`);
      }

      const mods = (modStmt.all(line.id) as Array<{ name: string }>).map((m) => m.name);
      fetchedLines.push({
        id: line.id,
        name: line.name,
        quantity: line.quantity,
        prep_station: line.prep_station,
        notes: line.notes,
        modifiers: mods,
      });
    }

    const fired = fireKdsPrepStations(ctx.db, {
      order,
      roundNumber,
      tableCode,
      lines: fetchedLines,
      actorId: ctx.actorId ?? 'user_owner_default',
      idempotencyKey: ctx.dryRun ? `dry_prt_${ctx.idempotencyKey}` : `prt_${ctx.idempotencyKey}`,
      nowIso,
    });

    return {
      order_id: order.id,
      shift_id: order.shift_id,
      round_number: roundNumber,
      fired_item_count: fired.firedCount,
      ticket_ids: fired.ticketIds,
      print_job_id: fired.printJobId,
    };
  },
});

// ============================================================
// #55 pos.order.refirePrep
// ============================================================
export interface OrderRefirePrepInput {
  order_id: string;
  reason: string;
  manager_user_id: string;
}

export interface OrderRefirePrepOutput {
  order_id: string;
  shift_id: string;
  round_number: number;
  superseded_ticket_ids: string[];
  new_ticket_ids: string[];
  print_job_id: string;
  source_print_job_id: string | null;
}

export const posOrderRefirePrepAction = defineAction<OrderRefirePrepInput, OrderRefirePrepOutput>({
  name: 'pos.order.refirePrep',
  module: 'pos',
  permissionCode: 'pos.order.refire',
  description:
    'Supersede existing KDS tickets for an order and emit a fresh round with manager approval',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.refirePrep');
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.refirePrep'),
      reason: requireString(obj, 'reason', 'pos.order.refirePrep'),
      manager_user_id: requireString(obj, 'manager_user_id', 'pos.order.refirePrep'),
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.order.items_fired',
      aggregateType: 'order',
      aggregateId: output.order_id,
      shiftId: output.shift_id,
      payload: {
        order_id: output.order_id,
        refire: true,
        round_number: output.round_number,
        superseded_ticket_ids: output.superseded_ticket_ids,
        new_ticket_ids: output.new_ticket_ids,
      },
    };
  },
  handler(ctx, input) {
    requireManagerOrOwner(ctx.db, input.manager_user_id, 'pos.order.refirePrep');
    const order = getOrderOrThrow(ctx.db, input.order_id);

    const existingTickets = ctx.db
      .prepare(
        `SELECT id, station, table_code
         FROM kds_tickets
         WHERE order_id = ? AND status NOT IN ('voided', 'superseded')
         ORDER BY rowid ASC`,
      )
      .all(order.id) as Array<{
      id: string;
      station: 'bar' | 'kitchen';
      table_code: string | null;
    }>;

    if (existingTickets.length === 0) {
      throw new Error(`NO_ACTIVE_TICKETS_TO_REFIRE: '${order.id}'`);
    }

    const prevPrint = ctx.db
      .prepare(
        `SELECT id
         FROM print_jobs
         WHERE order_id = ? AND document_type = 'prep_ticket'
         ORDER BY round_number DESC
         LIMIT 1`,
      )
      .get(order.id) as { id: string } | undefined;

    const roundNumber = nextOrderRoundNumber(ctx.db, order.id);
    const nowIso = new Date().toISOString();
    const supersededIds = existingTickets.map((t) => t.id);

    ctx.db
      .prepare(
        `UPDATE kds_tickets
         SET status = 'superseded'
         WHERE order_id = ? AND status NOT IN ('voided', 'superseded')`,
      )
      .run(order.id);

    const itemsToRefire = ctx.db
      .prepare(
        `SELECT oi.id, oi.quantity, i.name, i.prep_station
         FROM order_items oi
         JOIN items i ON i.id = oi.item_id
         WHERE oi.order_id = ? AND oi.voided_at IS NULL AND oi.sent_to_prep = 1`,
      )
      .all(order.id) as Array<{
      id: string;
      quantity: number;
      name: string;
      prep_station: 'bar' | 'kitchen' | 'none';
    }>;

    const fired = fireKdsPrepStations(ctx.db, {
      order,
      roundNumber,
      tableCode: existingTickets[0]?.table_code ?? null,
      lines: itemsToRefire,
      actorId: input.manager_user_id,
      idempotencyKey: ctx.dryRun ? `dry_prt_${ctx.idempotencyKey}` : `prt_${ctx.idempotencyKey}`,
      nowIso,
      sourcePrintJobId: prevPrint?.id ?? null,
      reason: input.reason,
      supersededTicketIds: supersededIds,
    });
    const newTicketIds = fired.ticketIds;
    const printJobId = fired.printJobId ?? newId('prt');

    return {
      order_id: order.id,
      shift_id: order.shift_id,
      round_number: roundNumber,
      superseded_ticket_ids: supersededIds,
      new_ticket_ids: newTicketIds,
      print_job_id: printJobId,
      source_print_job_id: prevPrint?.id ?? null,
    };
  },
});

// ============================================================
// #56 pos.order.transferTable
// ============================================================
export interface OrderTransferTableInput {
  order_id: string;
  target_table_id: string;
}

export interface OrderTransferTableOutput {
  order_id: string;
  previous_table_id: string | null;
  target_table_id: string;
}

export const posOrderTransferTableAction = defineAction<
  OrderTransferTableInput,
  OrderTransferTableOutput
>({
  name: 'pos.order.transferTable',
  module: 'pos',
  permissionCode: 'pos.order.transfer_table',
  description: 'Transfer an open dine-in order to another dining table',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.transferTable');
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.transferTable'),
      target_table_id: requireString(obj, 'target_table_id', 'pos.order.transferTable'),
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  handler(ctx, input) {
    const order = getOrderOrThrow(ctx.db, input.order_id);
    const targetTable = ctx.db
      .prepare('SELECT id, branch_id, table_code, status FROM dining_tables WHERE id = ?')
      .get(input.target_table_id) as
      | { id: string; branch_id: string; table_code: string; status: string }
      | undefined;

    if (!targetTable || targetTable.branch_id !== order.branch_id) {
      throw new Error(`TARGET_TABLE_NOT_FOUND_IN_BRANCH: '${input.target_table_id}'`);
    }
    if (targetTable.status === 'occupied') {
      throw new Error(`TARGET_TABLE_OCCUPIED: '${targetTable.id}'`);
    }

    if (order.table_id) {
      ctx.db
        .prepare("UPDATE dining_tables SET status = 'available', current_order_id = NULL WHERE id = ?")
        .run(order.table_id);
    }

    ctx.db
      .prepare("UPDATE dining_tables SET status = 'occupied', current_order_id = ? WHERE id = ?")
      .run(order.id, targetTable.id);
    ctx.db.prepare('UPDATE orders SET table_id = ? WHERE id = ?').run(targetTable.id, order.id);
    ctx.db
      .prepare('UPDATE kds_tickets SET table_code = ? WHERE order_id = ?')
      .run(targetTable.table_code, order.id);

    return {
      order_id: order.id,
      previous_table_id: order.table_id,
      target_table_id: targetTable.id,
    };
  },
});

// ============================================================
// #57 pos.order.mergeTables
// ============================================================
export interface OrderMergeTablesInput {
  source_table_id: string;
  target_table_id: string;
}

export interface OrderMergeTablesOutput {
  source_table_id: string;
  target_table_id: string;
  merged_source_order_id: string;
  target_order_id: string;
}

function consolidateOrdersIntoTarget(
  db: DatabaseSync,
  params: {
    sourceOrders: OrderRow[];
    targetOrder: OrderRow;
    mergeGroupId: string;
    targetTableId: string | null;
  },
): void {
  const { sourceOrders, targetOrder, mergeGroupId, targetTableId } = params;

  for (const src of sourceOrders) {
    if (src.id === targetOrder.id) continue;

    db.prepare(
      `UPDATE order_items
       SET order_id = ?
       WHERE order_id = ? AND voided_at IS NULL`,
    ).run(targetOrder.id, src.id);

    db.prepare(
      `UPDATE orders
       SET status = 'merged',
           merge_group_id = ?,
           merged_into_order_id = ?,
           amount_due_piasters = 0
       WHERE id = ?`,
    ).run(mergeGroupId, targetOrder.id, src.id);

    if (src.table_id && src.table_id !== targetTableId) {
      db.prepare("UPDATE dining_tables SET status = 'available', current_order_id = NULL WHERE id = ?").run(
        src.table_id,
      );
    }
  }

  const totalDiscount = sourceOrders.reduce((acc, o) => acc + o.discount_piasters, 0);
  db.prepare(
    `UPDATE orders
     SET merge_group_id = ?, discount_piasters = ?, table_id = COALESCE(?, table_id)
     WHERE id = ?`,
  ).run(mergeGroupId, totalDiscount, targetTableId, targetOrder.id);

  if (targetTableId) {
    db.prepare("UPDATE dining_tables SET status = 'occupied', current_order_id = ? WHERE id = ?").run(
      targetOrder.id,
      targetTableId,
    );
  }

  recalculateOrderTotals(db, targetOrder.id);
}

export const posOrderMergeTablesAction = defineAction<
  OrderMergeTablesInput,
  OrderMergeTablesOutput
>({
  name: 'pos.order.mergeTables',
  module: 'pos',
  permissionCode: 'pos.order.merge_tables',
  description: 'Merge active order from source dining table into target dining table order',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.mergeTables');
    const sourceTableId = requireString(obj, 'source_table_id', 'pos.order.mergeTables');
    const targetTableId = requireString(obj, 'target_table_id', 'pos.order.mergeTables');
    if (sourceTableId === targetTableId) {
      throw new Error('source_table_id and target_table_id must differ');
    }
    return { source_table_id: sourceTableId, target_table_id: targetTableId };
  },
  getEntityId(_input, output) {
    return output.target_order_id;
  },
  handler(ctx, input) {
    const srcTable = ctx.db
      .prepare('SELECT id, current_order_id FROM dining_tables WHERE id = ?')
      .get(input.source_table_id) as { id: string; current_order_id: string | null } | undefined;
    const dstTable = ctx.db
      .prepare('SELECT id, current_order_id FROM dining_tables WHERE id = ?')
      .get(input.target_table_id) as { id: string; current_order_id: string | null } | undefined;

    if (!srcTable?.current_order_id || !dstTable?.current_order_id) {
      throw new Error('BOTH_TABLES_MUST_HAVE_ACTIVE_ORDERS');
    }

    const srcOrder = getOrderOrThrow(ctx.db, srcTable.current_order_id);
    const dstOrder = getOrderOrThrow(ctx.db, dstTable.current_order_id);
    const mergeGroupId = newId('mg');

    consolidateOrdersIntoTarget(ctx.db, {
      sourceOrders: [dstOrder, srcOrder],
      targetOrder: dstOrder,
      mergeGroupId,
      targetTableId: dstTable.id,
    });

    return {
      source_table_id: input.source_table_id,
      target_table_id: input.target_table_id,
      merged_source_order_id: srcOrder.id,
      target_order_id: dstOrder.id,
    };
  },
});

// ============================================================
// #58 pos.order.splitCheck
// ============================================================
export interface SplitAllocationInput {
  order_item_ids?: string[];
  amount_piasters?: number;
}

export interface OrderSplitCheckInput {
  order_id: string;
  split_kind: 'equal' | 'custom';
  allocations: SplitAllocationInput[];
}

export interface OrderSplitCheckOutput {
  parent_order_id: string;
  parent_status: 'split_parent';
  split_group_id: string;
  split_kind: 'equal' | 'custom';
  child_orders: Array<{
    order_id: string;
    order_number: string;
    total_piasters: number;
  }>;
}

export const posOrderSplitCheckAction = defineAction<OrderSplitCheckInput, OrderSplitCheckOutput>({
  name: 'pos.order.splitCheck',
  module: 'pos',
  permissionCode: 'pos.order.split',
  description:
    'Split an open check into child checks while marking parent as split_parent (excluded from revenue)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.splitCheck');
    const splitKind = requireString(obj, 'split_kind', 'pos.order.splitCheck');
    if (splitKind !== 'equal' && splitKind !== 'custom') {
      throw new Error(`Invalid split_kind: '${splitKind}'`);
    }
    const rawAlloc = parseArrayInput(obj['allocations'], 'allocations', 'pos.order.splitCheck');
    if (rawAlloc.length < 2) {
      throw new Error('pos.order.splitCheck requires at least 2 allocations');
    }
    const allocations: SplitAllocationInput[] = rawAlloc.map((entry, idx) => {
      if (typeof entry === 'number' || typeof entry === 'string') {
        const amt = Number(entry);
        if (!Number.isInteger(amt) || amt <= 0) {
          throw new Error(`allocations[${idx}] amount must be > 0`);
        }
        return { amount_piasters: amt };
      }
      const rec = asRecord(entry, `allocations[${idx}]`);
      const itemIds =
        rec['order_item_ids'] !== undefined
          ? parseArrayInput(rec['order_item_ids'], 'order_item_ids', `allocations[${idx}]`).map(
              (v) => {
                if (typeof v !== 'string' || !v) {
                  throw new Error(`Invalid order_item_id in allocations[${idx}]`);
                }
                return v;
              },
            )
          : undefined;
      const amt = optionalInt(rec, 'amount_piasters');
      if (amt !== undefined && amt <= 0) {
        throw new Error(`allocations[${idx}].amount_piasters must be > 0`);
      }
      return {
        order_item_ids: itemIds,
        amount_piasters: amt,
      };
    });

    return {
      order_id: requireString(obj, 'order_id', 'pos.order.splitCheck'),
      split_kind: splitKind,
      allocations,
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  handler(ctx, input) {
    const parent = getOrderOrThrow(ctx.db, input.order_id);
    if (parent.status !== 'open' && parent.status !== 'on_hold') {
      throw new Error(`ORDER_CANNOT_SPLIT: status is '${parent.status}'`);
    }
    if (parent.paid_piasters > 0) {
      throw new Error('ORDER_ALREADY_HAS_PAYMENTS_CANNOT_SPLIT');
    }

    const activeItems = ctx.db
      .prepare(
        `SELECT id, item_id, variant_id, quantity, unit_price_piasters,
                modifiers_total_piasters, line_total_piasters, vat_applicable,
                tax_rate_bps, tax_policy_id, line_tax_piasters, line_service_piasters,
                line_food_cost_milli_piasters, notes, round_number, sent_to_prep
         FROM order_items
         WHERE order_id = ? AND voided_at IS NULL
         ORDER BY rowid ASC`,
      )
      .all(parent.id) as Array<{
      id: string;
      item_id: string;
      variant_id: string | null;
      quantity: number;
      unit_price_piasters: number;
      modifiers_total_piasters: number;
      line_total_piasters: number;
      vat_applicable: 0 | 1;
      tax_rate_bps: number;
      tax_policy_id: string;
      line_tax_piasters: number;
      line_service_piasters: number;
      line_food_cost_milli_piasters: number;
      notes: string | null;
      round_number: number;
      sent_to_prep: number;
    }>;

    if (activeItems.length === 0) {
      throw new Error('EMPTY_ORDER_CANNOT_SPLIT');
    }

    const splitGroupId = newId('sg');
    const createdAt = new Date().toISOString();
    const childOutputs: Array<{ order_id: string; order_number: string; total_piasters: number }> =
      [];

    const usesItemAlloc = input.allocations.every(
      (a) => Array.isArray(a.order_item_ids) && a.order_item_ids.length > 0,
    );

    if (usesItemAlloc) {
      const seenItemIds = new Set<string>();
      const itemMap = new Map(activeItems.map((it) => [it.id, it]));
      const allocWeights = input.allocations.map((a) =>
        (a.order_item_ids ?? []).reduce((sum, id) => {
          if (seenItemIds.has(id)) {
            throw new Error(`DUPLICATE_SPLIT_ITEM_ALLOCATION: '${id}'`);
          }
          const found = itemMap.get(id);
          if (!found) {
            throw new Error(`SPLIT_ITEM_NOT_FOUND: '${id}'`);
          }
          seenItemIds.add(id);
          return sum + found.line_total_piasters;
        }, 0),
      );
      if (seenItemIds.size !== activeItems.length) {
        throw new Error('SPLIT_ALLOCATIONS_MUST_COVER_ALL_ORDER_ITEMS');
      }

      const discountSplits = resolveSplitDiscountAllocation(parent.discount_piasters, allocWeights);

      for (let i = 0; i < input.allocations.length; i += 1) {
        const alloc = input.allocations[i];
        if (!alloc) continue;
        const childId = newId('ord');
        const childNum = generateNextOrderNumber(ctx.db);
        const childDiscount = discountSplits[i] ?? 0;

        ctx.db
          .prepare(
            `INSERT INTO orders (
              id, branch_id, device_id, shift_id, tax_policy_id, order_number,
              parent_order_id, split_group_id, split_kind, order_type, status,
              table_id, discount_piasters, delivery_fee_piasters,
              idempotency_key, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?, ?, ?, ?)`,
          )
          .run(
            childId,
            parent.branch_id,
            parent.device_id,
            parent.shift_id,
            parent.tax_policy_id,
            childNum,
            parent.id,
            splitGroupId,
            input.split_kind,
            parent.order_type,
            childDiscount,
            i === 0 ? parent.delivery_fee_piasters : 0,
            ctx.dryRun ? `dry_${ctx.idempotencyKey}:${i}` : `${ctx.idempotencyKey}:${i}`,
            ctx.actorId ?? 'user_owner_default',
            createdAt,
          );

        for (const origItemId of alloc.order_item_ids ?? []) {
          const origItem = itemMap.get(origItemId);
          if (!origItem) continue;
          ctx.db
            .prepare(
              `INSERT INTO order_items (
                id, order_id, item_id, variant_id, quantity,
                unit_price_piasters, modifiers_total_piasters, line_total_piasters,
                vat_applicable, tax_rate_bps, tax_policy_id,
                line_tax_piasters, line_service_piasters, line_food_cost_milli_piasters,
                notes, round_number, sent_to_prep
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              newId('oi'),
              childId,
              origItem.item_id,
              origItem.variant_id,
              origItem.quantity,
              origItem.unit_price_piasters,
              origItem.modifiers_total_piasters,
              origItem.line_total_piasters,
              origItem.vat_applicable,
              origItem.tax_rate_bps,
              origItem.tax_policy_id,
              origItem.line_tax_piasters,
              origItem.line_service_piasters,
              origItem.line_food_cost_milli_piasters,
              origItem.notes,
              origItem.round_number,
              origItem.sent_to_prep,
            );
        }

        const childTotals = recalculateOrderTotals(ctx.db, childId);
        childOutputs.push({
          order_id: childId,
          order_number: childNum,
          total_piasters: childTotals.total_piasters,
        });
      }
    } else {
      // Equal or custom monetary split covering exact parent totals
      const splitCount = input.allocations.length;
      const targetTotals: number[] = [];

      if (input.allocations.every((a) => a.amount_piasters !== undefined)) {
        for (const a of input.allocations) {
          targetTotals.push(a.amount_piasters ?? 0);
        }
        const sumCustom = targetTotals.reduce((x, y) => x + y, 0);
        if (sumCustom !== parent.total_piasters) {
          throw new Error(
            `SPLIT_TOTAL_MISMATCH: custom split sum (${sumCustom}) !== parent total (${parent.total_piasters})`,
          );
        }
      } else {
        const baseShare = Math.floor(parent.total_piasters / splitCount);
        let remainder = parent.total_piasters - baseShare * splitCount;
        for (let i = 0; i < splitCount; i += 1) {
          const extra = remainder > 0 ? 1 : 0;
          if (remainder > 0) remainder -= 1;
          targetTotals.push(baseShare + extra);
        }
      }

      const subSplits = resolveSplitDiscountAllocation(parent.subtotal_piasters, targetTotals);
      const discSplits = resolveSplitDiscountAllocation(parent.discount_piasters, targetTotals);
      const svcSplits = resolveSplitDiscountAllocation(parent.service_charge_piasters, targetTotals);
      const taxSplits = resolveSplitDiscountAllocation(parent.tax_piasters, targetTotals);
      const costSplits = resolveSplitDiscountAllocation(
        parent.calculated_food_cost_piasters,
        targetTotals,
      );

      for (let i = 0; i < splitCount; i += 1) {
        const childId = newId('ord');
        const childNum = generateNextOrderNumber(ctx.db);
        const childTotal = targetTotals[i] ?? 0;
        const childSub = subSplits[i] ?? 0;
        const childDisc = discSplits[i] ?? 0;
        const childSvc = svcSplits[i] ?? 0;
        const childTax = taxSplits[i] ?? 0;
        const childCost = costSplits[i] ?? 0;

        ctx.db
          .prepare(
            `INSERT INTO orders (
              id, branch_id, device_id, shift_id, tax_policy_id, order_number,
              parent_order_id, split_group_id, split_kind, order_type, status,
              table_id, subtotal_piasters, discount_piasters, service_charge_piasters,
              tax_piasters, total_piasters, amount_due_piasters, calculated_food_cost_piasters,
              idempotency_key, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            childId,
            parent.branch_id,
            parent.device_id,
            parent.shift_id,
            parent.tax_policy_id,
            childNum,
            parent.id,
            splitGroupId,
            input.split_kind,
            parent.order_type,
            childSub,
            childDisc,
            childSvc,
            childTax,
            childTotal,
            childTotal,
            childCost,
            ctx.dryRun ? `dry_${ctx.idempotencyKey}:${i}` : `${ctx.idempotencyKey}:${i}`,
            ctx.actorId ?? 'user_owner_default',
            createdAt,
          );

        const templateItem = activeItems[0];
        if (templateItem) {
          ctx.db
            .prepare(
              `INSERT INTO order_items (
                id, order_id, item_id, variant_id, quantity,
                unit_price_piasters, modifiers_total_piasters, line_total_piasters,
                vat_applicable, tax_rate_bps, tax_policy_id,
                line_tax_piasters, line_service_piasters, line_food_cost_milli_piasters,
                notes, round_number, sent_to_prep
              ) VALUES (?, ?, ?, ?, 1, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              newId('oi'),
              childId,
              templateItem.item_id,
              templateItem.variant_id,
              childSub,
              childSub,
              templateItem.vat_applicable,
              templateItem.tax_rate_bps,
              templateItem.tax_policy_id,
              childTax,
              childSvc,
              childCost * 1000,
              `Split share #${i + 1} of ${parent.order_number}`,
              templateItem.round_number,
              templateItem.sent_to_prep,
            );
        }

        childOutputs.push({
          order_id: childId,
          order_number: childNum,
          total_piasters: childTotal,
        });
      }
    }

    ctx.db
      .prepare(
        `UPDATE orders
         SET status = 'split_parent',
             split_group_id = ?,
             split_kind = ?,
             amount_due_piasters = 0
         WHERE id = ?`,
      )
      .run(splitGroupId, input.split_kind, parent.id);

    if (parent.table_id) {
      ctx.db
        .prepare("UPDATE dining_tables SET status = 'available', current_order_id = NULL WHERE id = ?")
        .run(parent.table_id);
    }

    return {
      parent_order_id: parent.id,
      parent_status: 'split_parent',
      split_group_id: splitGroupId,
      split_kind: input.split_kind,
      child_orders: childOutputs,
    };
  },
});

// ============================================================
// #59 pos.order.mergeOrders
// ============================================================
export interface OrderMergeOrdersInput {
  order_ids: string[];
  target_table_id?: string;
}

export interface OrderMergeOrdersOutput {
  target_order_id: string;
  target_order_number: string;
  merged_order_ids: string[];
  merge_group_id: string;
  total_piasters: number;
}

export const posOrderMergeOrdersAction = defineAction<
  OrderMergeOrdersInput,
  OrderMergeOrdersOutput
>({
  name: 'pos.order.mergeOrders',
  module: 'pos',
  permissionCode: 'pos.order.merge',
  description:
    'Consolidate multiple open orders into one active target order while marking sources as merged',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.mergeOrders');
    const rawIds = parseArrayInput(obj['order_ids'], 'order_ids', 'pos.order.mergeOrders');
    if (rawIds.length < 2) {
      throw new Error('pos.order.mergeOrders requires at least 2 order_ids');
    }
    const orderIds = rawIds.map((v, i) => {
      if (typeof v !== 'string' || !v.trim()) {
        throw new Error(`order_ids[${i}] must be a non-empty string`);
      }
      return v.trim();
    });
    return {
      order_ids: orderIds,
      target_table_id: optionalString(obj, 'target_table_id'),
    };
  },
  getEntityId(_input, output) {
    return output.target_order_id;
  },
  handler(ctx, input) {
    const sourceOrders = input.order_ids.map((id) => getOrderOrThrow(ctx.db, id));
    const first = sourceOrders[0];
    if (!first) {
      throw new Error('No source orders found');
    }

    for (const o of sourceOrders) {
      if (o.branch_id !== first.branch_id || o.shift_id !== first.shift_id) {
        throw new Error('MERGE_ORDERS_BRANCH_OR_SHIFT_MISMATCH');
      }
      if (o.status !== 'open' && o.status !== 'on_hold') {
        throw new Error(`ORDER_CANNOT_MERGE: '${o.id}' has status '${o.status}'`);
      }
      if (o.paid_piasters > 0) {
        throw new Error(`ORDER_WITH_PAYMENTS_CANNOT_MERGE: '${o.id}'`);
      }
    }

    const mergeGroupId = newId('mg');
    const targetOrderId = newId('ord');
    const targetOrderNumber = generateNextOrderNumber(ctx.db);
    const createdAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO orders (
          id, branch_id, device_id, shift_id, tax_policy_id, order_number,
          merge_group_id, order_type, status, table_id, delivery_fee_piasters,
          idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
      )
      .run(
        targetOrderId,
        first.branch_id,
        first.device_id,
        first.shift_id,
        first.tax_policy_id,
        targetOrderNumber,
        mergeGroupId,
        first.order_type,
        input.target_table_id ?? first.table_id ?? null,
        first.delivery_fee_piasters,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    const targetOrder = getOrderOrThrow(ctx.db, targetOrderId);
    consolidateOrdersIntoTarget(ctx.db, {
      sourceOrders,
      targetOrder,
      mergeGroupId,
      targetTableId: input.target_table_id ?? first.table_id ?? null,
    });

    const updatedTarget = getOrderOrThrow(ctx.db, targetOrderId);
    return {
      target_order_id: updatedTarget.id,
      target_order_number: updatedTarget.order_number,
      merged_order_ids: sourceOrders.map((o) => o.id),
      merge_group_id: mergeGroupId,
      total_piasters: updatedTarget.total_piasters,
    };
  },
});

// ============================================================
// #60 pos.order.applyDiscount
// ============================================================
export interface OrderApplyDiscountInput {
  order_id: string;
  discount_type: 'percent' | 'amount';
  value: number;
  reason: string;
  approved_by?: string;
  approver_pin?: string;
}

export interface OrderApplyDiscountOutput {
  order_id: string;
  discount_type: 'percent' | 'amount';
  discount_piasters: number;
  effective_discount_bps: number;
  approved_by: string | null;
  total_piasters: number;
}

export const posOrderApplyDiscountAction = defineAction<
  OrderApplyDiscountInput,
  OrderApplyDiscountOutput
>({
  name: 'pos.order.applyDiscount',
  module: 'pos',
  permissionCode: 'pos.order.discount',
  description:
    'Apply percent (bps) or amount discount enforcing single-order role bps cap and shift discount cap',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.applyDiscount');
    const discountType = requireString(obj, 'discount_type', 'pos.order.applyDiscount');
    if (discountType !== 'percent' && discountType !== 'amount') {
      throw new Error(`Invalid discount_type: '${discountType}'`);
    }
    const value = requireInt(obj, 'value', 'pos.order.applyDiscount');
    if (value < 0) {
      throw new Error('pos.order.applyDiscount.value must be >= 0');
    }
    if (discountType === 'percent' && value > 10000) {
      throw new Error('pos.order.applyDiscount percent value in bps must be <= 10000');
    }
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.applyDiscount'),
      discount_type: discountType,
      value,
      reason: requireString(obj, 'reason', 'pos.order.applyDiscount'),
      approved_by: optionalString(obj, 'approved_by'),
      approver_pin: optionalString(obj, 'approver_pin'),
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  handler(ctx, input) {
    const order = getOrderOrThrow(ctx.db, input.order_id);
    if (
      ['completed', 'out_with_courier', 'refunded', 'split_parent', 'merged'].includes(order.status) ||
      order.status.startsWith('voided') ||
      order.paid_piasters > 0
    ) {
      throw new Error(`ORDER_NOT_DISCOUNTABLE: '${order.id}' status=${order.status}`);
    }
    if (order.subtotal_piasters <= 0) {
      throw new Error('CANNOT_DISCOUNT_EMPTY_ORDER');
    }

    const discountPiasters =
      input.discount_type === 'percent'
        ? Math.round((order.subtotal_piasters * input.value) / 10000)
        : Math.min(input.value, order.subtotal_piasters);

    if (input.discount_type === 'amount' && input.value > order.subtotal_piasters) {
      throw new Error(
        `DISCOUNT_EXCEEDS_SUBTOTAL: ${input.value} > subtotal ${order.subtotal_piasters}`,
      );
    }

    const effectiveBps =
      input.discount_type === 'percent'
        ? input.value
        : Math.round((discountPiasters * 10000) / order.subtotal_piasters);

    const actorUserId = ctx.actorId ?? 'user_owner_default';
    const actorRow = ctx.db
      .prepare(
        `SELECT u.id, r.code AS role_code, r.max_order_discount_bps
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1`,
      )
      .get(actorUserId) as
      | { id: string; role_code: string; max_order_discount_bps: number }
      | undefined;

    if (!actorRow) {
      throw new Error(`ACTOR_USER_NOT_FOUND_OR_INACTIVE: '${actorUserId}'`);
    }

    const branchRow = ctx.db
      .prepare('SELECT cashier_max_shift_discount_piasters FROM branches WHERE id = ?')
      .get(order.branch_id) as { cashier_max_shift_discount_piasters: number };

    const priorShiftDiscRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(discount_piasters), 0) AS used_discount
         FROM orders
         WHERE shift_id = ?
           AND id <> ?
           AND status NOT IN ('split_parent', 'merged', 'voided_before_prep', 'voided_after_prep')`,
      )
      .get(order.shift_id, order.id) as { used_discount: number } | undefined;
    const projectedShiftDiscount = Number(priorShiftDiscRow?.used_discount ?? 0) + discountPiasters;

    const orderCostRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(
           CASE
             WHEN oi.line_food_cost_milli_piasters > 0 THEN oi.line_food_cost_milli_piasters
             ELSE oi.quantity * i.avg_cost_milli_piasters
           END
         ), 0) AS total_cost_milli
         FROM order_items oi
         JOIN items i ON i.id = oi.item_id
         WHERE oi.order_id = ? AND oi.voided_at IS NULL`,
      )
      .get(order.id) as unknown as { total_cost_milli: number } | undefined;
    const orderCostPiasters = Math.round(Number(orderCostRow?.total_cost_milli ?? 0) / 1000);
    const fallsBelowCost =
      orderCostPiasters > 0 && order.subtotal_piasters - discountPiasters < orderCostPiasters;

    const exceedsOrderRoleCap = effectiveBps > actorRow.max_order_discount_bps;
    const exceedsShiftCashierCap =
      actorRow.role_code === 'cashier' &&
      projectedShiftDiscount > branchRow.cashier_max_shift_discount_piasters;

    const approverId = input.approved_by ?? ctx.overrideByUserId ?? null;

    if (exceedsOrderRoleCap || exceedsShiftCashierCap || fallsBelowCost) {
      if (!approverId) {
        if (fallsBelowCost) {
          throw new Error(
            `BELOW_COST_SALE_BLOCKED: discounted subtotal ${order.subtotal_piasters - discountPiasters} is below item cost ${orderCostPiasters}; manager approval + PIN required`,
          );
        }
        if (exceedsOrderRoleCap) {
          throw new Error(
            `DISCOUNT_CAP_EXCEEDED: ${effectiveBps} bps exceeds role '${actorRow.role_code}' limit (${actorRow.max_order_discount_bps} bps); manager approval + PIN required`,
          );
        }
        throw new Error(
          `SHIFT_DISCOUNT_CAP_EXCEEDED: shift discount total ${projectedShiftDiscount} exceeds cashier limit ${branchRow.cashier_max_shift_discount_piasters}; manager approval required`,
        );
      }

      requireManagerOrOwner(ctx.db, approverId, 'pos.order.applyDiscount');
      if (input.approved_by && ctx.overrideByUserId !== approverId) {
        if (!input.approver_pin) {
          throw new Error(
            'MANAGER_PIN_REQUIRED: approver_pin must be verified when exceeding discount cap or selling below cost',
          );
        }
        verifyUserPin(ctx.db, approverId, input.approver_pin);
      }
    }

    ctx.db
      .prepare(
        `UPDATE orders
         SET discount_piasters = ?,
             discount_type = ?,
             discount_reason = ?,
             discount_approved_by = ?
         WHERE id = ?`,
      )
      .run(discountPiasters, input.discount_type, input.reason, approverId, order.id);

    const updated = recalculateOrderTotals(ctx.db, order.id);

    return {
      order_id: order.id,
      discount_type: input.discount_type,
      discount_piasters: discountPiasters,
      effective_discount_bps: effectiveBps,
      approved_by: approverId,
      total_piasters: updated.total_piasters,
    };
  },
});

// ============================================================
// #61 pos.order.payAndComplete
// ============================================================
export interface OrderPaymentAllocationInput {
  payment_method: PaymentMethod;
  amount_piasters: number;
  cash_tendered_piasters?: number;
  change_piasters?: number;
  reference_number?: string;
  aggregator_name?: string;
  pending_confirmation?: boolean;
}

export interface OrderPayAndCompleteInput {
  order_id: string;
  payments: OrderPaymentAllocationInput[];
  tip_piasters?: number;
  apply_cash_rounding?: boolean;
  allow_partial?: boolean;
  allow_credit_sale?: boolean;
}

export interface OrderPayAndCompleteOutput {
  order_id: string;
  shift_id: string;
  status: 'on_hold' | 'partially_paid' | 'out_with_courier' | 'completed';
  payment_ids: string[];
  total_piasters: number;
  rounding_piasters: number;
  tip_piasters: number;
  paid_piasters: number;
  amount_due_piasters?: number;
  journal_entry_id: string | null;
  cogs_journal_entry_id: string | null;
  payment_review_status?: 'payment_pending_review';
  recognition_mode?: 'pending_review' | 'initial_sale' | 'receivable_settlement';
}

function deductReadyItemInventory(
  db: DatabaseSync,
  params: {
    warehouseId: string;
    branchId: string;
    itemId: string;
    quantity: number;
    orderId: string;
    actorId: string;
    idempotencyKeyPrefix: string;
  },
): number {
  const itemRow = db
    .prepare(
      `SELECT id, avg_cost_milli_piasters, cost_remainder_milli_piasters, auto_86_on_zero_stock
       FROM items WHERE id = ?`,
    )
    .get(params.itemId) as {
    id: string;
    avg_cost_milli_piasters: number;
    cost_remainder_milli_piasters: number;
    auto_86_on_zero_stock: number;
  };

  const whCost = getWarehouseItemCost(db, params.warehouseId, params.itemId);
  const unitCostMilli = whCost.avgCostMilliPiasters;
  const exactCostMilli = unitCostMilli * params.quantity;
  const accumulatedMilli = exactCostMilli + whCost.costRemainderMilliPiasters;
  const bookedCostPiasters = Math.max(0, Math.round(accumulatedMilli / 1000));
  const newRemainder = accumulatedMilli - bookedCostPiasters * 1000;
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO stock_movements (
      id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
      unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
      cost_basis, reference_type, reference_id, void_of_movement_id,
      idempotency_key, actor_type, created_by, created_at
    ) VALUES (?, ?, ?, 'sale_deduction', ?, ?, ?, ?, 'avg_cost', 'pos_order', ?, NULL, ?, 'system', ?, ?)`,
  ).run(
    newId('mov'),
    params.warehouseId,
    params.itemId,
    -params.quantity,
    unitCostMilli,
    bookedCostPiasters,
    newRemainder,
    params.orderId,
    params.idempotencyKeyPrefix,
    params.actorId,
    nowIso,
  );

  db.prepare('UPDATE items SET cost_remainder_milli_piasters = ? WHERE id = ?').run(
    newRemainder,
    params.itemId,
  );
  rebuildItemCostProjection(db, params.itemId, params.warehouseId);

  if (itemRow.auto_86_on_zero_stock === 1) {
    const balanceRow = db
      .prepare(
        `SELECT COALESCE(SUM(sm.quantity_delta_base_units), 0) AS qty
         FROM stock_movements sm
         JOIN warehouses w ON w.id = sm.warehouse_id
         WHERE w.branch_id = ? AND w.is_active = 1 AND sm.item_id = ?`,
      )
      .get(params.branchId, params.itemId) as { qty: number } | undefined;

    if ((balanceRow?.qty ?? 0) <= 0) {
      const prevAvail = db
        .prepare('SELECT reason FROM item_availability WHERE item_id = ? AND branch_id = ?')
        .get(params.itemId, params.branchId) as { reason: string | null } | undefined;

      db.prepare(
        `INSERT INTO item_availability (
          id, item_id, branch_id, is_available, reason, actor_type, updated_by, approved_by_user_id, updated_at
        ) VALUES (?, ?, ?, 0, 'sold_out', 'system', ?, NULL, ?)
        ON CONFLICT(item_id, branch_id) DO UPDATE SET
          is_available = 0,
          reason = 'sold_out',
          actor_type = excluded.actor_type,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at`,
      ).run(newId('avail'), params.itemId, params.branchId, params.actorId, nowIso);

      db.prepare(
        `INSERT INTO item_availability_log (
          id, item_id, branch_id, reason, previous_reason, actor_type, approved_by_user_id, changed_by, changed_at
        ) VALUES (?, ?, ?, 'auto_86', ?, 'system', NULL, ?, ?)`,
      ).run(
        newId('avlog'),
        params.itemId,
        params.branchId,
        prevAvail?.reason ?? null,
        params.actorId,
        nowIso,
      );
    }
  }

  return bookedCostPiasters;
}

export const posOrderPayAndCompleteAction = defineAction<
  OrderPayAndCompleteInput,
  OrderPayAndCompleteOutput
>({
  name: 'pos.order.payAndComplete',
  module: 'pos',
  permissionCode: 'pos.order.pay',
  description:
    'Settle order payments with exact piaster parity, apply invoice rounding, deduct recipe stock, and post sale + COGS journals (supports credit sales on 1140 with erp.credit.sale)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.payAndComplete');
    const allowCreditSale = optionalBoolBit(obj, 'allow_credit_sale', 0) === 1;
    const allowPartial = optionalBoolBit(obj, 'allow_partial', 0) === 1;
    const rawPayments =
      obj['payments'] === undefined && allowCreditSale
        ? []
        : parseArrayInput(obj['payments'], 'payments', 'pos.order.payAndComplete');
    if (rawPayments.length === 0 && !allowCreditSale) {
      throw new Error('pos.order.payAndComplete.payments must not be empty');
    }
    const payments: OrderPaymentAllocationInput[] = rawPayments.map((entry, idx) => {
      const rec = asRecord(entry, `payments[${idx}]`);
      const method = requireString(rec, 'payment_method', `payments[${idx}]`);
      if (
        method !== 'cash' &&
        method !== 'card' &&
        method !== 'wallet' &&
        method !== 'instapay' &&
        method !== 'cod' &&
        method !== 'aggregator_app'
      ) {
        throw new Error(`Invalid payment_method in payments[${idx}]: '${method}'`);
      }
      const amt = requireInt(rec, 'amount_piasters', `payments[${idx}]`);
      if (amt <= 0) {
        throw new Error(`payments[${idx}].amount_piasters must be > 0`);
      }
      return {
        payment_method: method,
        amount_piasters: amt,
        cash_tendered_piasters: optionalInt(rec, 'cash_tendered_piasters'),
        change_piasters: optionalInt(rec, 'change_piasters'),
        reference_number: optionalString(rec, 'reference_number'),
        aggregator_name: optionalString(rec, 'aggregator_name'),
        pending_confirmation: optionalBoolBit(rec, 'pending_confirmation', 0) === 1,
      };
    });

    const tip = optionalInt(obj, 'tip_piasters') ?? 0;
    if (tip < 0) {
      throw new Error('pos.order.payAndComplete.tip_piasters must be >= 0');
    }

    return {
      order_id: requireString(obj, 'order_id', 'pos.order.payAndComplete'),
      payments,
      tip_piasters: tip,
      apply_cash_rounding: optionalBoolBit(obj, 'apply_cash_rounding', 0) === 1,
      allow_partial: allowPartial,
      allow_credit_sale: allowCreditSale,
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  buildOutboxEvent(_input, output) {
    if (output.recognition_mode !== 'initial_sale') {
      return null;
    }
    return {
      eventType: 'pos.sale_completed',
      aggregateType: 'order',
      aggregateId: output.order_id,
      shiftId: output.shift_id,
      payload: {
        order_id: output.order_id,
        shift_id: output.shift_id,
        total_piasters: output.total_piasters,
        journal_entry_id: output.journal_entry_id,
      },
    };
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);
    const order = getOrderOrThrow(ctx.db, input.order_id);

    if (
      order.status === 'split_parent' ||
      order.status === 'merged' ||
      order.status === 'completed' ||
      order.status === 'refunded' ||
      order.status.startsWith('voided')
    ) {
      throw new Error(`ORDER_CANNOT_BE_PAID: '${order.id}' has status '${order.status}'`);
    }

    const policy = resolveBranchTaxPolicy(ctx.db, order.branch_id, order.tax_policy_id);
    const paymentsSum = input.payments.reduce((acc, p) => acc + p.amount_piasters, 0);
    const tipPiasters = input.tip_piasters ?? 0;
    const allowsUnderpayment = input.allow_partial === true || input.allow_credit_sale === true;

    if (input.allow_credit_sale === true) {
      assertOwnerOrDelegatedCapability(ctx, 'erp.credit.sale', 'pos.order.pay');
      if (!order.customer_id) {
        throw new Error(
          'CREDIT_SALE_REQUIRES_CUSTOMER: credit sales on 1140 customer_receivable require a registered customer_id',
        );
      }
      const custExists = ctx.db
        .prepare('SELECT id FROM customers WHERE id = ?')
        .get(order.customer_id) as { id: string } | undefined;
      if (!custExists) {
        throw new Error(
          `CREDIT_SALE_REQUIRES_CUSTOMER: registered customer '${order.customer_id}' not found`,
        );
      }
      if (order.total_piasters <= 0) {
        throw new Error('CREDIT_SALE_EMPTY_ORDER: cannot record a credit sale with zero total');
      }
      if (order.status === 'partially_paid' && paymentsSum === 0) {
        throw new Error(
          'CREDIT_SALE_ALREADY_OPEN: order already has an open customer receivable balance',
        );
      }
    }

    const isCashOnly =
      input.payments.length > 0 && input.payments.every((p) => p.payment_method === 'cash');
    const roundingCandidate = applyInvoiceCashRounding(
      order.total_piasters,
      policy.cash_rounding_step_piasters,
    );

    let roundingDelta = order.rounding_piasters;
    if (order.paid_piasters === 0) {
      if (input.apply_cash_rounding && input.payments.some((p) => p.payment_method === 'cash')) {
        roundingDelta = roundingCandidate.roundingDeltaPiasters;
      } else if (
        isCashOnly &&
        paymentsSum === roundingCandidate.roundedTotalPiasters + tipPiasters &&
        !allowsUnderpayment
      ) {
        roundingDelta = roundingCandidate.roundingDeltaPiasters;
      }
    }

    const remainingBeforeTip =
      order.total_piasters + roundingDelta - order.paid_piasters;
    const expectedSum = remainingBeforeTip + tipPiasters;

    if (!allowsUnderpayment) {
      if (paymentsSum !== expectedSum) {
        throw new Error(
          `PAYMENT_TOTAL_MISMATCH: sum(payments)=${paymentsSum} !== expected=${expectedSum} (remaining=${remainingBeforeTip} + tip=${tipPiasters})`,
        );
      }
    } else if (paymentsSum > expectedSum) {
      throw new Error(
        `PAYMENT_EXCEEDS_DUE: sum(payments)=${paymentsSum} > expected=${expectedSum}`,
      );
    }

    const isSubsequentPartialSettlement = order.status === 'partially_paid';
    const hasPendingConfirmation = input.payments.some((p) => p.pending_confirmation === true);
    const nowIso = new Date().toISOString();
    const actorId = ctx.actorId ?? 'user_owner_default';
    const paymentIds: string[] = [];

    if (!hasPendingConfirmation && !isSubsequentPartialSettlement && order.order_type === 'dine_in') {
      const unfiredPrepLines = ctx.db
        .prepare(
          `SELECT oi.id, i.name, oi.quantity, i.prep_station
           FROM order_items oi
           JOIN items i ON i.id = oi.item_id
           WHERE oi.order_id = ?
             AND oi.voided_at IS NULL
             AND oi.sent_to_prep = 0
             AND i.prep_station IN ('bar', 'kitchen')`,
        )
        .all(order.id) as Array<{
        id: string;
        name: string;
        quantity: number;
        prep_station: 'bar' | 'kitchen';
      }>;
      if (unfiredPrepLines.length > 0) {
        const controls = readBranchShiftControls(ctx.db, order.branch_id);
        if (!controls.kds_auto_fire_on_pay) {
          throw new Error(
            `DINE_IN_UNFIRED_ITEMS_BLOCKED: dine_in order '${order.id}' has ${unfiredPrepLines.length} unfired kitchen/bar items`,
          );
        }
        let tableCode: string | null = null;
        if (order.table_id) {
          const tRow = ctx.db
            .prepare('SELECT table_code FROM dining_tables WHERE id = ?')
            .get(order.table_id) as { table_code: string } | undefined;
          tableCode = tRow?.table_code ?? null;
        }
        const roundNumber = nextOrderRoundNumber(ctx.db, order.id);
        fireKdsPrepStations(ctx.db, {
          order,
          roundNumber,
          tableCode,
          lines: unfiredPrepLines,
          actorId,
          idempotencyKey: ctx.dryRun
            ? `dry_autofire_${ctx.idempotencyKey}`
            : `autofire_${ctx.idempotencyKey}`,
          nowIso,
        });
      }
    }

    if (hasPendingConfirmation) {
      let tipPending = tipPiasters;
      for (let i = 0; i < input.payments.length; i += 1) {
        const p = input.payments[i];
        if (!p) continue;
        let tipSlice = 0;
        if (tipPending > 0 && i === input.payments.length - 1) {
          tipSlice = Math.min(tipPending, p.amount_piasters);
          tipPending -= tipSlice;
        }
        const saleSlice = p.amount_piasters - tipSlice;
        if (saleSlice > 0) {
          const payId = newId('pay');
          ctx.db
            .prepare(
              `INSERT INTO order_payments (
                id, order_id, shift_id, original_shift_id, payment_method, payment_kind,
                aggregator_name, amount_piasters, cash_tendered_piasters, change_piasters,
                reference_number, cod_collected_at, settlement_status,
                idempotency_key, created_at
              ) VALUES (?, ?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?, NULL, 'pending', ?, ?)`,
            )
            .run(
              payId,
              order.id,
              order.shift_id,
              order.shift_id,
              p.payment_method,
              p.aggregator_name ?? null,
              saleSlice,
              p.cash_tendered_piasters ?? null,
              p.change_piasters ?? 0,
              p.reference_number ?? null,
              ctx.dryRun
                ? `dry_payrev_${ctx.idempotencyKey}:${i}`
                : `${ctx.idempotencyKey}:rev:${i}`,
              nowIso,
            );
          paymentIds.push(payId);
        }
      }

      ctx.db
        .prepare("UPDATE orders SET status = 'on_hold', rounding_piasters = ? WHERE id = ?")
        .run(roundingDelta, order.id);

      ctx.db
        .prepare(
          `INSERT INTO settings (key, branch_id, value_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(
          `order_payment_review:${order.id}`,
          order.branch_id,
          JSON.stringify({
            order_id: order.id,
            status: 'payment_pending_review',
            payment_ids: paymentIds,
            created_at: nowIso,
          }),
          nowIso,
        );

      return {
        order_id: order.id,
        shift_id: order.shift_id,
        status: 'on_hold',
        payment_ids: paymentIds,
        total_piasters: order.total_piasters + roundingDelta,
        rounding_piasters: roundingDelta,
        tip_piasters: tipPiasters,
        paid_piasters: order.paid_piasters,
        journal_entry_id: null,
        cogs_journal_entry_id: null,
        payment_review_status: 'payment_pending_review',
        recognition_mode: 'pending_review',
      };
    }

    ctx.db.prepare('DELETE FROM settings WHERE key = ?').run(`order_payment_review:${order.id}`);
    ctx.db
      .prepare(
        "DELETE FROM order_payments WHERE order_id = ? AND settlement_status = 'pending' AND payment_method != 'cod'",
      )
      .run(order.id);

    // Allocate tip_piasters off the last payment row cleanly if tips exist
    let tipRemaining = tipPiasters;
    const salePaymentsByRole = new Map<string, number>();

    for (let i = 0; i < input.payments.length; i += 1) {
      const p = input.payments[i];
      if (!p) continue;

      let tipSlice = 0;
      if (tipRemaining > 0 && i === input.payments.length - 1) {
        tipSlice = Math.min(tipRemaining, p.amount_piasters);
        tipRemaining -= tipSlice;
      }
      const saleSlice = p.amount_piasters - tipSlice;

      const isCod = p.payment_method === 'cod';
      if (saleSlice > 0) {
        const payId = newId('pay');
        ctx.db
          .prepare(
            `INSERT INTO order_payments (
              id, order_id, shift_id, original_shift_id, payment_method, payment_kind,
              aggregator_name, amount_piasters, cash_tendered_piasters, change_piasters,
              reference_number, cod_collected_at, settlement_status,
              idempotency_key, created_at
            ) VALUES (?, ?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
          )
          .run(
            payId,
            order.id,
            order.shift_id,
            order.shift_id,
            p.payment_method,
            p.aggregator_name ?? null,
            saleSlice,
            p.cash_tendered_piasters ?? null,
            p.change_piasters ?? 0,
            p.reference_number ?? null,
            isCod ? 'pending' : 'settled',
            ctx.dryRun ? `dry_pay_${ctx.idempotencyKey}:${i}` : `${ctx.idempotencyKey}:sale:${i}`,
            nowIso,
          );
        paymentIds.push(payId);

        const role = paymentMethodToAccountRole(p.payment_method);
        salePaymentsByRole.set(role, (salePaymentsByRole.get(role) ?? 0) + saleSlice);
      }

      if (tipSlice > 0) {
        const tipPayId = newId('pay');
        ctx.db
          .prepare(
            `INSERT INTO order_payments (
              id, order_id, shift_id, original_shift_id, payment_method, payment_kind,
              amount_piasters, settlement_status, idempotency_key, created_at
            ) VALUES (?, ?, ?, ?, ?, 'tip', ?, ?, ?, ?)`,
          )
          .run(
            tipPayId,
            order.id,
            order.shift_id,
            order.shift_id,
            p.payment_method,
            tipSlice,
            isCod ? 'pending' : 'settled',
            ctx.dryRun ? `dry_tip_${ctx.idempotencyKey}:${i}` : `${ctx.idempotencyKey}:tip:${i}`,
            nowIso,
          );
        paymentIds.push(tipPayId);

        const role = paymentMethodToAccountRole(p.payment_method);
        salePaymentsByRole.set(role, (salePaymentsByRole.get(role) ?? 0) + tipSlice);
      }
    }

    const totalAppliedToOrder = paymentsSum - tipPiasters;
    const newPaidPiasters = order.paid_piasters + totalAppliedToOrder;
    const newAmountDue = Math.max(
      0,
      order.total_piasters + roundingDelta - newPaidPiasters,
    );
    const hasCod = input.payments.some((p) => p.payment_method === 'cod');
    const finalStatus: 'partially_paid' | 'out_with_courier' | 'completed' =
      newAmountDue > 0 ? 'partially_paid' : hasCod ? 'out_with_courier' : 'completed';

    ctx.db
      .prepare(
        `UPDATE orders
         SET status = ?,
             rounding_piasters = ?,
             tip_piasters = tip_piasters + ?,
             paid_piasters = ?,
             amount_due_piasters = ?,
             closed_in_shift_id = CASE WHEN ? IN ('completed', 'out_with_courier') THEN ? ELSE closed_in_shift_id END,
             completed_at = CASE WHEN ? IN ('completed', 'out_with_courier') THEN ? ELSE completed_at END
         WHERE id = ?`,
      )
      .run(
        finalStatus,
        roundingDelta,
        tipPiasters,
        newPaidPiasters,
        newAmountDue,
        finalStatus,
        order.shift_id,
        finalStatus,
        nowIso,
        order.id,
      );

    if (finalStatus !== 'partially_paid' && order.table_id) {
      ctx.db
        .prepare("UPDATE dining_tables SET status = 'available', current_order_id = NULL WHERE id = ?")
        .run(order.table_id);
    }

    if (hasCod && order.courier_user_id) {
      ctx.db
        .prepare(
          `INSERT INTO driver_custody (
            id, courier_user_id, shift_id, order_id, amount_piasters, assigned_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(order_id) DO UPDATE SET
            amount_piasters = excluded.amount_piasters,
            courier_user_id = excluded.courier_user_id`,
        )
        .run(
          newId('dcust'),
          order.courier_user_id,
          order.shift_id,
          order.id,
          order.total_piasters + roundingDelta,
          nowIso,
        );
    }

    let saleJournalEntryId: string | null = null;
    let cogsJournalEntryId: string | null = null;

    if (!isSubsequentPartialSettlement) {
      const jeLines: Array<{
        system_role: string;
        subledger_entity_type?: 'customer' | null;
        subledger_entity_id?: string | null;
        debit_piasters: number;
        credit_piasters: number;
        memo: string;
      }> = [];

      for (const [role, amount] of salePaymentsByRole.entries()) {
        if (amount > 0) {
          jeLines.push({
            system_role: role,
            debit_piasters: amount,
            credit_piasters: 0,
            memo: `Order ${order.order_number} (${role})`,
          });
        }
      }

      if (newAmountDue > 0) {
        jeLines.push({
          system_role: 'customer_receivable',
          subledger_entity_type: order.customer_id ? 'customer' : null,
          subledger_entity_id: order.customer_id,
          debit_piasters: newAmountDue,
          credit_piasters: 0,
          memo: `Order ${order.order_number} customer receivable`,
        });
      }

      if (order.discount_piasters > 0) {
        jeLines.push({
          system_role: 'discounts_allowed',
          debit_piasters: order.discount_piasters,
          credit_piasters: 0,
          memo: `Order ${order.order_number} discount`,
        });
      }

      if (roundingDelta < 0) {
        jeLines.push({
          system_role: 'rounding_gain_loss',
          debit_piasters: Math.abs(roundingDelta),
          credit_piasters: 0,
          memo: 'Cash rounding loss',
        });
      } else if (roundingDelta > 0) {
        jeLines.push({
          system_role: 'rounding_gain_loss',
          debit_piasters: 0,
          credit_piasters: roundingDelta,
          memo: 'Cash rounding gain',
        });
      }

      if (order.subtotal_piasters > 0) {
        jeLines.push({
          system_role: getRevenueSystemRoleForOrderType(order.order_type),
          debit_piasters: 0,
          credit_piasters: order.subtotal_piasters,
          memo: `Sales revenue (${order.order_type})`,
        });
      }
      if (order.service_charge_piasters > 0) {
        jeLines.push({
          system_role: 'service_charge_revenue',
          debit_piasters: 0,
          credit_piasters: order.service_charge_piasters,
          memo: 'Service charge revenue',
        });
      }
      if (order.delivery_fee_piasters > 0) {
        jeLines.push({
          system_role: 'delivery_fee_revenue',
          debit_piasters: 0,
          credit_piasters: order.delivery_fee_piasters,
          memo: 'Delivery fee revenue',
        });
      }
      if (order.tax_piasters > 0) {
        jeLines.push({
          system_role: 'vat_output_payable',
          debit_piasters: 0,
          credit_piasters: order.tax_piasters,
          memo: 'VAT output payable',
        });
      }
      if (order.tip_piasters + tipPiasters > 0) {
        jeLines.push({
          system_role: 'tips_payable',
          debit_piasters: 0,
          credit_piasters: order.tip_piasters + tipPiasters,
          memo: 'Staff tips payable',
        });
      }

      const saleJe = postBalancedJournalEntry(ctx.db, {
        branchId: order.branch_id,
        entryDate: todayIsoDate(),
        description: `POS sale ${order.order_number}`,
        referenceType: 'pos_sale',
        referenceId: order.id,
        idempotencyKey: ctx.dryRun
          ? `dry_jesale_${ctx.idempotencyKey}`
          : `jesale_${ctx.idempotencyKey}`,
        createdBy: actorId,
        lines: jeLines,
      });
      saleJournalEntryId = saleJe.journal_entry_id;

      // Deduct recipe/ready stock and post COGS journal entry
      const activeLines = ctx.db
        .prepare(
          `SELECT oi.id, oi.item_id, oi.variant_id, oi.quantity, i.item_type, i.name
           FROM order_items oi
           JOIN items i ON i.id = oi.item_id
           WHERE oi.order_id = ? AND oi.voided_at IS NULL`,
        )
        .all(order.id) as Array<{
        id: string;
        item_id: string;
        variant_id: string | null;
        quantity: number;
        item_type: string;
        name: string;
      }>;

      const warehouseId = getDefaultPrepWarehouseId(ctx.db, order.branch_id);
      let totalBookedCogs = 0;

      for (let li = 0; li < activeLines.length; li += 1) {
        const line = activeLines[li];
        if (!line) continue;

        const modRows = ctx.db
          .prepare('SELECT modifier_id FROM order_item_modifiers WHERE order_item_id = ?')
          .all(line.id) as Array<{ modifier_id: string }>;
        const modifierIds = modRows.map((m) => m.modifier_id);

        if (line.item_type === 'recipe_item') {
          const hasRecipe = ctx.db
            .prepare('SELECT id FROM recipes WHERE parent_item_id = ? LIMIT 1')
            .get(line.item_id);
          if (!hasRecipe) {
            throw new Error(
              `RECIPE_MISSING: recipe_item '${line.item_id}' (${line.name}) has no configured recipe`,
            );
          }
          const fallbackRow = ctx.db
            .prepare(
              `SELECT variant_key
               FROM recipes
               WHERE parent_item_id = ?
               ORDER BY CASE WHEN variant_key IN ('BASE', 'default') THEN 0 ELSE 1 END, rowid ASC
               LIMIT 1`,
            )
            .get(line.item_id) as { variant_key: string } | undefined;
          let variantKey = fallbackRow?.variant_key ?? 'BASE';
          if (line.variant_id) {
            const vRow = ctx.db
              .prepare('SELECT name FROM item_variants WHERE id = ?')
              .get(line.variant_id) as { name: string } | undefined;
            if (
              vRow &&
              ctx.db
                .prepare(
                  'SELECT id FROM recipes WHERE parent_item_id = ? AND variant_key = ? LIMIT 1',
                )
                .get(line.item_id, vRow.name)
            ) {
              variantKey = vRow.name;
            }
          }
          const dedRes = deductOrderRecipeStock(ctx.db, {
            warehouseId,
            branchId: order.branch_id,
            parentItemId: line.item_id,
            variantKey,
            orderQty: line.quantity,
            modifierIds,
            referenceType: 'pos_order',
            referenceId: order.id,
            actorType: ctx.actorType,
            createdBy: actorId,
            idempotencyKeyPrefix: ctx.dryRun
              ? `dry_ded_${ctx.idempotencyKey}:${li}`
              : `ded_${ctx.idempotencyKey}:${li}`,
          });
          totalBookedCogs += dedRes.totalBookedCostPiasters;
        } else if (line.item_type === 'ready_item' || line.item_type === 'raw_ingredient') {
          totalBookedCogs += deductReadyItemInventory(ctx.db, {
            warehouseId,
            branchId: order.branch_id,
            itemId: line.item_id,
            quantity: line.quantity,
            orderId: order.id,
            actorId,
            idempotencyKeyPrefix: ctx.dryRun
              ? `dry_rded_${ctx.idempotencyKey}:${li}`
              : `rded_${ctx.idempotencyKey}:${li}`,
          });
        }
      }

      if (totalBookedCogs > 0) {
        const cogsJe = postBalancedJournalEntry(ctx.db, {
          branchId: order.branch_id,
          entryDate: todayIsoDate(),
          description: `COGS for POS sale ${order.order_number}`,
          referenceType: 'pos_cogs',
          referenceId: order.id,
          idempotencyKey: ctx.dryRun
            ? `dry_jecogs_${ctx.idempotencyKey}`
            : `jecogs_${ctx.idempotencyKey}`,
          createdBy: actorId,
          lines: [
            {
              system_role: 'cogs_food_cost',
              debit_piasters: totalBookedCogs,
              credit_piasters: 0,
              memo: `Food cost (${order.order_number})`,
            },
            {
              system_role: 'inventory_asset',
              debit_piasters: 0,
              credit_piasters: totalBookedCogs,
              memo: `Inventory issue (${order.order_number})`,
            },
          ],
        });
        cogsJournalEntryId = cogsJe.journal_entry_id;
      }
    } else {
      const settlementLines: Array<{
        system_role: string;
        subledger_entity_type?: 'customer' | null;
        subledger_entity_id?: string | null;
        debit_piasters: number;
        credit_piasters: number;
        memo: string;
      }> = [];

      for (const [role, amount] of salePaymentsByRole.entries()) {
        if (amount > 0) {
          settlementLines.push({
            system_role: role,
            debit_piasters: amount,
            credit_piasters: 0,
            memo: `Order ${order.order_number} receivable settlement (${role})`,
          });
        }
      }
      if (totalAppliedToOrder > 0) {
        settlementLines.push({
          system_role: 'customer_receivable',
          subledger_entity_type: order.customer_id ? 'customer' : null,
          subledger_entity_id: order.customer_id,
          debit_piasters: 0,
          credit_piasters: totalAppliedToOrder,
          memo: `Settle customer receivable (${order.order_number})`,
        });
      }
      if (tipPiasters > 0) {
        settlementLines.push({
          system_role: 'tips_payable',
          debit_piasters: 0,
          credit_piasters: tipPiasters,
          memo: 'Staff tips payable (settlement)',
        });
      }

      if (settlementLines.length > 0) {
        const settleJe = postBalancedJournalEntry(ctx.db, {
          branchId: order.branch_id,
          entryDate: todayIsoDate(),
          description: `POS receivable settlement ${order.order_number}`,
          referenceType: 'pos_receivable_settlement',
          referenceId: order.id,
          idempotencyKey: ctx.dryRun
            ? `dry_jesettle_${ctx.idempotencyKey}`
            : `jesettle_${ctx.idempotencyKey}`,
          createdBy: actorId,
          lines: settlementLines,
        });
        saleJournalEntryId = settleJe.journal_entry_id;
      }
    }

    if (finalStatus !== 'partially_paid') {
      // Queue customer receipt print job when order completes
      const receiptPrintRound =
        Number(
          (
            ctx.db
              .prepare(
                `SELECT COALESCE(MAX(round_number), 0) AS r
                 FROM print_jobs
                 WHERE order_id = ? AND document_type = 'receipt'`,
              )
              .get(order.id) as { r: number } | undefined
          )?.r ?? 0,
        ) + 1;

      ctx.db
        .prepare(
          `INSERT INTO print_jobs (
            id, order_id, round_number, printer_name, document_type,
            payload_json, status, idempotency_key, created_by, created_at
          ) VALUES (?, ?, ?, 'receipt_printer_1', 'receipt', ?, 'queued', ?, ?, ?)`,
        )
        .run(
          newId('prt'),
          order.id,
          receiptPrintRound,
          JSON.stringify({
            order_id: order.id,
            order_number: order.order_number,
            total_piasters: order.total_piasters + roundingDelta,
          }),
          ctx.dryRun ? `dry_rcpt_${ctx.idempotencyKey}` : `rcpt_${ctx.idempotencyKey}`,
          actorId,
          nowIso,
        );
    }

    return {
      order_id: order.id,
      shift_id: order.shift_id,
      status: finalStatus,
      payment_ids: paymentIds,
      total_piasters: order.total_piasters + roundingDelta,
      rounding_piasters: roundingDelta,
      tip_piasters: tipPiasters,
      paid_piasters: newPaidPiasters,
      amount_due_piasters: newAmountDue,
      journal_entry_id: saleJournalEntryId,
      cogs_journal_entry_id: cogsJournalEntryId,
      recognition_mode: isSubsequentPartialSettlement ? 'receivable_settlement' : 'initial_sale',
    };
  },
});

// ============================================================
// #62 pos.order.voidItem
// ============================================================
export interface OrderVoidItemInput {
  order_id: string;
  order_item_id: string;
  reason: string;
  approved_by_user_id?: string;
}

export interface OrderVoidItemOutput {
  void_id: string;
  order_id: string;
  shift_id: string;
  order_item_id: string;
  void_stage: 'before_prep' | 'after_prep' | 'served';
  total_piasters: number;
}

export const posOrderVoidItemAction = defineAction<OrderVoidItemInput, OrderVoidItemOutput>({
  name: 'pos.order.voidItem',
  module: 'pos',
  permissionCode: 'pos.order.void_item',
  description:
    'Void a single order item; derives void_stage automatically and requires manager approval after prep',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order_void',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.voidItem');
    if (obj['void_stage'] !== undefined) {
      throw new Error('MANUAL_VOID_STAGE_FORBIDDEN: void_stage is derived automatically');
    }
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.voidItem'),
      order_item_id: requireString(obj, 'order_item_id', 'pos.order.voidItem'),
      reason: requireString(obj, 'reason', 'pos.order.voidItem'),
      approved_by_user_id: optionalString(obj, 'approved_by_user_id'),
    };
  },
  getEntityId(_input, output) {
    return output.void_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.order.voided',
      aggregateType: 'order_void',
      aggregateId: output.void_id,
      shiftId: output.shift_id,
      payload: {
        void_id: output.void_id,
        order_id: output.order_id,
        order_item_id: output.order_item_id,
        void_stage: output.void_stage,
      },
    };
  },
  handler(ctx, input) {
    const order = getOrderOrThrow(ctx.db, input.order_id);
    const hasPendingReview = Boolean(
      ctx.db.prepare('SELECT key FROM settings WHERE key = ?').get(`order_payment_review:${order.id}`),
    );
    if (
      hasPendingReview ||
      order.status === 'partially_paid' ||
      order.status === 'split_parent' ||
      order.status === 'merged' ||
      order.status === 'completed' ||
      order.status === 'refunded' ||
      order.status.startsWith('voided')
    ) {
      throw new Error(`ORDER_NOT_EDITABLE: '${order.id}' has status '${order.status}'`);
    }
    const item = ctx.db
      .prepare(
        `SELECT id, line_total_piasters, voided_at
         FROM order_items
         WHERE id = ? AND order_id = ?`,
      )
      .get(input.order_item_id, order.id) as
      | { id: string; line_total_piasters: number; voided_at: string | null }
      | undefined;

    if (!item || item.voided_at !== null) {
      throw new Error(`ORDER_ITEM_NOT_FOUND_OR_ALREADY_VOIDED: '${input.order_item_id}'`);
    }

    const derivedStage = deriveVoidStage(ctx.db, order.id, item.id);
    const approverId = input.approved_by_user_id ?? ctx.overrideByUserId ?? null;
    if (derivedStage !== 'before_prep') {
      if (!approverId) {
        throw new Error(
          `MANAGER_APPROVAL_REQUIRED: void_stage '${derivedStage}' requires approved_by_user_id`,
        );
      }
      requireManagerOrOwner(ctx.db, approverId, 'pos.order.voidItem');
    }

    const nowIso = new Date().toISOString();
    const performedBy = ctx.actorId ?? 'user_owner_default';
    const voidId = newId('void');

    ctx.db
      .prepare(
        `UPDATE order_items
         SET voided_at = ?, void_reason = ?, voided_by = ?
         WHERE id = ?`,
      )
      .run(nowIso, input.reason, performedBy, item.id);

    ctx.db
      .prepare("UPDATE kds_ticket_items SET status = 'voided' WHERE order_item_id = ?")
      .run(item.id);

    // If every item on any affected KDS ticket is now voided, mark ticket voided too
    ctx.db
      .prepare(
        `UPDATE kds_tickets
         SET status = 'voided'
         WHERE order_id = ?
           AND status NOT IN ('superseded', 'voided')
           AND NOT EXISTS (
             SELECT 1 FROM kds_ticket_items kti
             WHERE kti.ticket_id = kds_tickets.id AND kti.status <> 'voided'
           )`,
      )
      .run(order.id);

    ctx.db
      .prepare(
        `INSERT INTO order_voids (
          id, order_id, order_item_id, void_type, void_stage, restock,
          amount_piasters, reason, performed_by_user_id, approved_by_user_id,
          idempotency_key, created_at
        ) VALUES (?, ?, ?, 'item', ?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        voidId,
        order.id,
        item.id,
        derivedStage,
        item.line_total_piasters,
        input.reason,
        performedBy,
        approverId,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        nowIso,
      );

    const updated = recalculateOrderTotals(ctx.db, order.id);

    return {
      void_id: voidId,
      order_id: order.id,
      shift_id: order.shift_id,
      order_item_id: item.id,
      void_stage: derivedStage,
      total_piasters: updated.total_piasters,
    };
  },
});

// ============================================================
// #63 pos.order.voidOrder
// ============================================================
export interface OrderVoidOrderInput {
  order_id: string;
  reason: string;
  approved_by_user_id?: string;
}

export interface OrderVoidOrderOutput {
  void_id: string;
  order_id: string;
  shift_id: string;
  void_stage: 'before_prep' | 'after_prep' | 'served';
  order_status: 'voided_before_prep' | 'voided_after_prep';
}

export const posOrderVoidOrderAction = defineAction<OrderVoidOrderInput, OrderVoidOrderOutput>({
  name: 'pos.order.voidOrder',
  module: 'pos',
  permissionCode: 'pos.order.void_order',
  description:
    'Void an entire unpaid order; derives void_stage automatically and marks associated KDS tickets voided',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order_void',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.voidOrder');
    if (obj['void_stage'] !== undefined) {
      throw new Error('MANUAL_VOID_STAGE_FORBIDDEN: void_stage is derived automatically');
    }
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.voidOrder'),
      reason: requireString(obj, 'reason', 'pos.order.voidOrder'),
      approved_by_user_id: optionalString(obj, 'approved_by_user_id'),
    };
  },
  getEntityId(_input, output) {
    return output.void_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.order.voided',
      aggregateType: 'order_void',
      aggregateId: output.void_id,
      shiftId: output.shift_id,
      payload: {
        void_id: output.void_id,
        order_id: output.order_id,
        void_stage: output.void_stage,
        order_status: output.order_status,
      },
    };
  },
  handler(ctx, input) {
    const order = getOrderOrThrow(ctx.db, input.order_id);
    if (order.status.startsWith('voided')) {
      throw new Error(`ORDER_ALREADY_VOIDED: '${order.id}'`);
    }
    if (order.status === 'split_parent' || order.status === 'merged') {
      throw new Error(`ORDER_NOT_VOIDABLE: '${order.id}' status=${order.status}`);
    }
    if (
      order.status === 'completed' ||
      order.status === 'out_with_courier' ||
      order.status === 'refunded' ||
      order.paid_piasters > 0
    ) {
      throw new Error(`COMPLETED_ORDER_MUST_USE_REFUND: '${order.id}'`);
    }

    const derivedStage = deriveVoidStage(ctx.db, order.id);
    const approverId = input.approved_by_user_id ?? ctx.overrideByUserId ?? null;
    if (derivedStage !== 'before_prep') {
      if (!approverId) {
        throw new Error(
          `MANAGER_APPROVAL_REQUIRED: void_stage '${derivedStage}' requires approved_by_user_id`,
        );
      }
      requireManagerOrOwner(ctx.db, approverId, 'pos.order.voidOrder');
    }

    const nowIso = new Date().toISOString();
    const performedBy = ctx.actorId ?? 'user_owner_default';
    const voidId = newId('void');
    const voidType = derivedStage === 'before_prep' ? 'order_before_prep' : 'order_after_prep';
    const nextOrderStatus: 'voided_before_prep' | 'voided_after_prep' =
      derivedStage === 'before_prep' ? 'voided_before_prep' : 'voided_after_prep';

    ctx.db
      .prepare(
        `UPDATE orders
         SET status = ?,
             voided_at = ?,
             voided_by_user_id = ?,
             amount_due_piasters = 0
         WHERE id = ?`,
      )
      .run(nextOrderStatus, nowIso, performedBy, order.id);

    ctx.db
      .prepare(
        `UPDATE order_items
         SET voided_at = ?, void_reason = ?, voided_by = ?
         WHERE order_id = ? AND voided_at IS NULL`,
      )
      .run(nowIso, input.reason, performedBy, order.id);

    ctx.db
      .prepare(
        `UPDATE kds_ticket_items
         SET status = 'voided'
         WHERE ticket_id IN (SELECT id FROM kds_tickets WHERE order_id = ?)`,
      )
      .run(order.id);

    ctx.db
      .prepare(
        `UPDATE kds_tickets
         SET status = 'voided'
         WHERE order_id = ? AND status <> 'superseded'`,
      )
      .run(order.id);

    if (order.table_id) {
      ctx.db
        .prepare("UPDATE dining_tables SET status = 'available', current_order_id = NULL WHERE id = ?")
        .run(order.table_id);
    }

    ctx.db
      .prepare(
        `INSERT INTO order_voids (
          id, order_id, order_item_id, void_type, void_stage, restock,
          amount_piasters, reason, performed_by_user_id, approved_by_user_id,
          idempotency_key, created_at
        ) VALUES (?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        voidId,
        order.id,
        voidType,
        derivedStage,
        order.total_piasters,
        input.reason,
        performedBy,
        approverId,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        nowIso,
      );

    return {
      void_id: voidId,
      order_id: order.id,
      shift_id: order.shift_id,
      void_stage: derivedStage,
      order_status: nextOrderStatus,
    };
  },
});

// ============================================================
// #64 pos.order.refund
// ============================================================
export interface RefundAllocationInput {
  payment_id: string;
  amount_piasters: number;
  payment_method?: PaymentMethod;
}

export interface OrderRefundInput {
  order_id: string;
  amount_piasters: number;
  allocations?: RefundAllocationInput[];
  restock: 0 | 1;
  reason: string;
  approved_by_user_id: string;
  refund_shift_id?: string;
}

export interface OrderRefundOutput {
  void_id: string;
  order_id: string;
  shift_id: string;
  amount_piasters: number;
  restock: 0 | 1;
  refund_payment_ids: string[];
  journal_entry_id: string;
  cogs_journal_entry_id: string | null;
}

export const posOrderRefundAction = defineAction<OrderRefundInput, OrderRefundOutput>({
  name: 'pos.order.refund',
  module: 'pos',
  permissionCode: 'pos.order.refund',
  description:
    'Refund a paid order enforcing same payment_method SQLite trigger and restock=1/0 inventory & COGS accounting',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order_void',
  validate(raw) {
    const obj = asRecord(raw, 'pos.order.refund');
    const amount = requireInt(obj, 'amount_piasters', 'pos.order.refund');
    if (amount <= 0) {
      throw new Error('pos.order.refund.amount_piasters must be > 0');
    }
    const restock = requireBit(obj, 'restock', 'pos.order.refund');
    let allocations: RefundAllocationInput[] | undefined;
    if (obj['allocations'] !== undefined) {
      const rawAlloc = parseArrayInput(obj['allocations'], 'allocations', 'pos.order.refund');
      allocations = rawAlloc.map((entry, idx) => {
        const rec = asRecord(entry, `allocations[${idx}]`);
        const aAmt = requireInt(rec, 'amount_piasters', `allocations[${idx}]`);
        if (aAmt <= 0) {
          throw new Error(`allocations[${idx}].amount_piasters must be > 0`);
        }
        const m = optionalString(rec, 'payment_method') as PaymentMethod | undefined;
        return {
          payment_id: requireString(rec, 'payment_id', `allocations[${idx}]`),
          amount_piasters: aAmt,
          payment_method: m,
        };
      });
    }
    return {
      order_id: requireString(obj, 'order_id', 'pos.order.refund'),
      amount_piasters: amount,
      allocations,
      restock,
      reason: requireString(obj, 'reason', 'pos.order.refund'),
      approved_by_user_id: requireString(obj, 'approved_by_user_id', 'pos.order.refund'),
      refund_shift_id: optionalString(obj, 'refund_shift_id'),
    };
  },
  getEntityId(_input, output) {
    return output.void_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.order.refunded',
      aggregateType: 'order_void',
      aggregateId: output.void_id,
      shiftId: output.shift_id,
      payload: {
        void_id: output.void_id,
        order_id: output.order_id,
        amount_piasters: output.amount_piasters,
        restock: output.restock,
        journal_entry_id: output.journal_entry_id,
      },
    };
  },
  handler(ctx, input) {
    const order = getOrderOrThrow(ctx.db, input.order_id);
    requireManagerOrOwner(ctx.db, input.approved_by_user_id, 'pos.order.refund');
    if (order.status === 'refunded') {
      throw new Error(`ORDER_ALREADY_REFUNDED: '${order.id}'`);
    }
    if (order.status !== 'completed' && order.status !== 'out_with_courier') {
      throw new Error(`ORDER_NOT_REFUNDABLE: '${order.id}' status=${order.status}`);
    }

    const activeShiftId = input.refund_shift_id ?? order.shift_id;
    const origSalePayments = ctx.db
      .prepare(
        `SELECT id, payment_method, amount_piasters, shift_id
         FROM order_payments
         WHERE order_id = ? AND payment_kind = 'sale'
         ORDER BY rowid ASC`,
      )
      .all(order.id) as Array<{
      id: string;
      payment_method: PaymentMethod;
      amount_piasters: number;
      shift_id: string;
    }>;

    if (origSalePayments.length === 0) {
      throw new Error(`NO_PAYMENTS_TO_REFUND: '${order.id}'`);
    }

    const priorRefundRows = ctx.db
      .prepare(
        `SELECT reversal_of_payment_id, amount_piasters
         FROM order_payments
         WHERE order_id = ? AND payment_kind = 'refund'`,
      )
      .all(order.id) as Array<{ reversal_of_payment_id: string | null; amount_piasters: number }>;
    const priorRefundedByPayment = new Map<string, number>();
    let priorTotalRefunded = 0;
    for (const rr of priorRefundRows) {
      priorTotalRefunded += rr.amount_piasters;
      if (rr.reversal_of_payment_id) {
        priorRefundedByPayment.set(
          rr.reversal_of_payment_id,
          (priorRefundedByPayment.get(rr.reversal_of_payment_id) ?? 0) + rr.amount_piasters,
        );
      }
    }
    const totalPaidSale = origSalePayments.reduce((s, p) => s + p.amount_piasters, 0);
    if (priorTotalRefunded + input.amount_piasters > totalPaidSale) {
      throw new Error(
        `REFUND_EXCEEDS_PAID_AMOUNT: prior=${priorTotalRefunded} + requested=${input.amount_piasters} > paid=${totalPaidSale}`,
      );
    }

    const refundRowsPlan: Array<{
      origPaymentId: string;
      origMethod: PaymentMethod;
      chosenMethod: PaymentMethod;
      amountPiasters: number;
    }> = [];

    if (input.allocations && input.allocations.length > 0) {
      const allocSum = input.allocations.reduce((s, a) => s + a.amount_piasters, 0);
      if (allocSum !== input.amount_piasters) {
        throw new Error(
          `REFUND_ALLOCATIONS_SUM_MISMATCH: allocations=${allocSum} !== amount=${input.amount_piasters}`,
        );
      }
      const allocSumByPayment = new Map<string, number>();
      for (const alloc of input.allocations) {
        const orig = origSalePayments.find((p) => p.id === alloc.payment_id);
        if (!orig) {
          throw new Error(`ORIGINAL_PAYMENT_NOT_FOUND: '${alloc.payment_id}'`);
        }
        const nextForOrig = (allocSumByPayment.get(orig.id) ?? 0) + alloc.amount_piasters;
        const remainingForOrig = Math.max(
          0,
          orig.amount_piasters - (priorRefundedByPayment.get(orig.id) ?? 0),
        );
        if (nextForOrig > remainingForOrig) {
          throw new Error(
            `REFUND_EXCEEDS_PAYMENT_BALANCE: payment '${orig.id}' requested=${nextForOrig} > remaining=${remainingForOrig}`,
          );
        }
        allocSumByPayment.set(orig.id, nextForOrig);
        refundRowsPlan.push({
          origPaymentId: orig.id,
          origMethod: orig.payment_method,
          chosenMethod: alloc.payment_method ?? orig.payment_method,
          amountPiasters: alloc.amount_piasters,
        });
      }
    } else {
      let rem = input.amount_piasters;
      for (const orig of origSalePayments) {
        if (rem <= 0) break;
        const remainingForOrig = Math.max(
          0,
          orig.amount_piasters - (priorRefundedByPayment.get(orig.id) ?? 0),
        );
        if (remainingForOrig <= 0) continue;
        const take = Math.min(rem, remainingForOrig);
        rem -= take;
        refundRowsPlan.push({
          origPaymentId: orig.id,
          origMethod: orig.payment_method,
          chosenMethod: orig.payment_method,
          amountPiasters: take,
        });
      }
      if (rem > 0) {
        throw new Error(
          `REFUND_EXCEEDS_PAID_AMOUNT: requested=${input.amount_piasters}`,
        );
      }
    }

    const nowIso = new Date().toISOString();
    const refundPaymentIds: string[] = [];
    const refundCreditByRole = new Map<string, number>();

    for (let i = 0; i < refundRowsPlan.length; i += 1) {
      const row = refundRowsPlan[i];
      if (!row) continue;
      const refundPayId = newId('pay');

      // Direct INSERT lets trg_refund_same_payment_method enforce exact payment_method match
      ctx.db
        .prepare(
          `INSERT INTO order_payments (
            id, order_id, shift_id, original_shift_id, payment_method, payment_kind,
            amount_piasters, settlement_status, reversal_of_payment_id,
            idempotency_key, created_at
          ) VALUES (?, ?, ?, ?, ?, 'refund', ?, 'settled', ?, ?, ?)`,
        )
        .run(
          refundPayId,
          order.id,
          activeShiftId,
          order.shift_id,
          row.chosenMethod,
          row.amountPiasters,
          row.origPaymentId,
          ctx.dryRun
            ? `dry_refpay_${ctx.idempotencyKey}:${i}`
            : `refpay_${ctx.idempotencyKey}:${i}`,
          nowIso,
        );

      refundPaymentIds.push(refundPayId);
      const role = paymentMethodToAccountRole(row.chosenMethod);
      refundCreditByRole.set(role, (refundCreditByRole.get(role) ?? 0) + row.amountPiasters);
    }

    // Reverse proportional or exact Revenue + Service + VAT + Rounding vs tender asset
    const orderGrossWithRounding = order.total_piasters + order.rounding_piasters;
    const isFullRefund =
      priorTotalRefunded === 0 && input.amount_piasters === orderGrossWithRounding;
    const isClosingRefund = priorTotalRefunded + input.amount_piasters >= totalPaidSale;

    const netSales = Math.max(0, order.subtotal_piasters - order.discount_piasters);
    let revVat = 0;
    let revService = 0;
    let revDelivery = 0;
    let revRounding = 0;
    let revSales = 0;

    if (isFullRefund) {
      revVat = order.tax_piasters;
      revService = order.service_charge_piasters;
      revDelivery = order.delivery_fee_piasters;
      revRounding = order.rounding_piasters;
      revSales = input.amount_piasters - revVat - revService - revDelivery - revRounding;
    } else if (orderGrossWithRounding > 0) {
      const rawVat = Math.round((order.tax_piasters * input.amount_piasters) / orderGrossWithRounding);
      const rawService = Math.round(
        (order.service_charge_piasters * input.amount_piasters) / orderGrossWithRounding,
      );
      const rawDelivery = Math.round(
        (order.delivery_fee_piasters * input.amount_piasters) / orderGrossWithRounding,
      );
      revVat = Math.min(rawVat, input.amount_piasters);
      revService = Math.min(rawService, input.amount_piasters - revVat);
      revDelivery = Math.min(rawDelivery, input.amount_piasters - revVat - revService);
      revSales = input.amount_piasters - revVat - revService - revDelivery;
    } else {
      revSales = input.amount_piasters;
    }

    const revJeLines: Array<{
      system_role: string;
      debit_piasters: number;
      credit_piasters: number;
      memo: string;
    }> = [];

    if (revSales > 0) {
      revJeLines.push({
        system_role: getRevenueSystemRoleForOrderType(order.order_type),
        debit_piasters: revSales,
        credit_piasters: 0,
        memo: `Refund revenue (${order.order_number}, net=${netSales})`,
      });
    }
    if (revService > 0) {
      revJeLines.push({
        system_role: 'service_charge_revenue',
        debit_piasters: revService,
        credit_piasters: 0,
        memo: 'Refund service charge',
      });
    }
    if (revDelivery > 0) {
      revJeLines.push({
        system_role: 'delivery_fee_revenue',
        debit_piasters: revDelivery,
        credit_piasters: 0,
        memo: 'Refund delivery fee',
      });
    }
    if (revVat > 0) {
      revJeLines.push({
        system_role: 'vat_output_payable',
        debit_piasters: revVat,
        credit_piasters: 0,
        memo: 'Refund VAT output',
      });
    }
    if (revRounding > 0) {
      revJeLines.push({
        system_role: 'rounding_gain_loss',
        debit_piasters: revRounding,
        credit_piasters: 0,
        memo: 'Reverse rounding gain',
      });
    } else if (revRounding < 0) {
      revJeLines.push({
        system_role: 'rounding_gain_loss',
        debit_piasters: 0,
        credit_piasters: Math.abs(revRounding),
        memo: 'Reverse rounding loss',
      });
    }

    for (const [role, creditAmt] of refundCreditByRole.entries()) {
      if (creditAmt > 0) {
        revJeLines.push({
          system_role: role,
          debit_piasters: 0,
          credit_piasters: creditAmt,
          memo: `Refund paid via ${role}`,
        });
      }
    }

    const performedBy = ctx.actorId ?? input.approved_by_user_id;
    const revJe = postBalancedJournalEntry(ctx.db, {
      branchId: order.branch_id,
      entryDate: todayIsoDate(),
      description: `Order refund ${order.order_number}: ${input.reason}`,
      referenceType: 'pos_refund',
      referenceId: order.id,
      idempotencyKey: ctx.dryRun ? `dry_jeref_${ctx.idempotencyKey}` : `jeref_${ctx.idempotencyKey}`,
      createdBy: performedBy,
      lines: revJeLines,
    });

    // Inventory & COGS handling per restock flag (Appendix B #15 vs #16)
    const saleMovements = ctx.db
      .prepare(
        `SELECT id, warehouse_id, item_id, quantity_delta_base_units,
                unit_cost_milli_piasters, cost_piasters_total
         FROM stock_movements
         WHERE reference_type = 'pos_order'
           AND reference_id = ?
           AND movement_type = 'sale_deduction'`,
      )
      .all(order.id) as Array<{
      id: string;
      warehouse_id: string;
      item_id: string;
      quantity_delta_base_units: number;
      unit_cost_milli_piasters: number;
      cost_piasters_total: number;
    }>;

    const priorReversals = ctx.db
      .prepare(
        `SELECT void_of_movement_id,
                COALESCE(SUM(ABS(quantity_delta_base_units)), 0) AS reversed_qty,
                COALESCE(SUM(cost_piasters_total), 0) AS reversed_cost
         FROM stock_movements
         WHERE reference_type = 'pos_refund'
           AND reference_id = ?
           AND movement_type = 'sale_reversal'
         GROUP BY void_of_movement_id`,
      )
      .all(order.id) as Array<{
      void_of_movement_id: string | null;
      reversed_qty: number;
      reversed_cost: number;
    }>;
    const priorReversedMap = new Map(
      priorReversals
        .filter(
          (
            r,
          ): r is {
            void_of_movement_id: string;
            reversed_qty: number;
            reversed_cost: number;
          } => Boolean(r.void_of_movement_id),
        )
        .map((r) => [r.void_of_movement_id, r]),
    );

    let totalCostReversal = 0;
    const affectedRestockItems: Array<{ warehouseId: string; itemId: string }> = [];

    for (let mi = 0; mi < saleMovements.length; mi += 1) {
      const mov = saleMovements[mi];
      if (!mov) continue;
      const origQty = Math.abs(mov.quantity_delta_base_units);
      const prevRev = priorReversedMap.get(mov.id);
      const remQty = Math.max(0, origQty - (prevRev?.reversed_qty ?? 0));
      const remCost = Math.max(0, mov.cost_piasters_total - (prevRev?.reversed_cost ?? 0));
      const rawCostPart = isClosingRefund
        ? remCost
        : Math.round((mov.cost_piasters_total * input.amount_piasters) / Math.max(1, orderGrossWithRounding));
      const costPart = Math.min(remCost, rawCostPart);
      totalCostReversal += costPart;

      if (input.restock === 1 && remQty > 0) {
        const rawRestockQty = isClosingRefund
          ? remQty
          : Math.max(
              1,
              Math.round((origQty * input.amount_piasters) / Math.max(1, orderGrossWithRounding)),
            );
        const restockQty = Math.min(remQty, rawRestockQty);
        ctx.db
          .prepare(
            `INSERT INTO stock_movements (
              id, warehouse_id, item_id, movement_type, quantity_delta_base_units,
              unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters,
              cost_basis, reference_type, reference_id, void_of_movement_id,
              idempotency_key, actor_type, created_by, created_at
            ) VALUES (?, ?, ?, 'sale_reversal', ?, ?, ?, 0, 'avg_cost', 'pos_refund', ?, ?, ?, 'user', ?, ?)`,
          )
          .run(
            newId('mov'),
            mov.warehouse_id,
            mov.item_id,
            restockQty,
            mov.unit_cost_milli_piasters,
            costPart,
            order.id,
            mov.id,
            ctx.dryRun
              ? `dry_restock_${ctx.idempotencyKey}:${mi}`
              : `restock_${ctx.idempotencyKey}:${mi}`,
            performedBy,
            nowIso,
          );
        affectedRestockItems.push({ warehouseId: mov.warehouse_id, itemId: mov.item_id });
      }
    }

    for (const target of affectedRestockItems) {
      rebuildItemCostProjection(ctx.db, target.itemId, target.warehouseId);
    }

    let cogsJeId: string | null = null;
    if (totalCostReversal > 0) {
      const cogsJe = postBalancedJournalEntry(ctx.db, {
        branchId: order.branch_id,
        entryDate: todayIsoDate(),
        description: `Refund COGS (${input.restock === 1 ? 'restock' : 'waste'}) for ${order.order_number}`,
        referenceType: 'pos_refund_cogs',
        referenceId: order.id,
        idempotencyKey: ctx.dryRun
          ? `dry_jerefcogs_${ctx.idempotencyKey}`
          : `jerefcogs_${ctx.idempotencyKey}`,
        createdBy: performedBy,
        lines: [
          {
            system_role: input.restock === 1 ? 'inventory_asset' : 'waste_expense',
            debit_piasters: totalCostReversal,
            credit_piasters: 0,
            memo: input.restock === 1 ? 'Restock inventory on refund' : 'Non-restock refund waste',
          },
          {
            system_role: 'cogs_food_cost',
            debit_piasters: 0,
            credit_piasters: totalCostReversal,
            memo: 'Reverse COGS on refund',
          },
        ],
      });
      cogsJeId = cogsJe.journal_entry_id;
    }

    const voidId = newId('void');
    ctx.db
      .prepare(
        `INSERT INTO order_voids (
          id, order_id, order_item_id, void_type, void_stage, restock,
          amount_piasters, reason, performed_by_user_id, approved_by_user_id,
          reversal_payment_id, journal_entry_id, idempotency_key, created_at
        ) VALUES (?, ?, NULL, 'refund', 'served', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        voidId,
        order.id,
        input.restock,
        input.amount_piasters,
        input.reason,
        performedBy,
        input.approved_by_user_id,
        refundPaymentIds[0] ?? null,
        revJe.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        nowIso,
      );

    if (isClosingRefund) {
      ctx.db.prepare("UPDATE orders SET status = 'refunded' WHERE id = ?").run(order.id);
    }

    return {
      void_id: voidId,
      order_id: order.id,
      shift_id: activeShiftId,
      amount_piasters: input.amount_piasters,
      restock: input.restock,
      refund_payment_ids: refundPaymentIds,
      journal_entry_id: revJe.journal_entry_id,
      cogs_journal_entry_id: cogsJeId,
    };
  },
});

export interface OrderListInput {
  branch_id?: string;
  shift_id?: string;
  status?: string;
  from_date?: string;
  to_date?: string;
  search?: string;
  limit: number;
  offset: number;
}

export interface OrderListOutput {
  total_count: number;
  limit: number;
  offset: number;
  orders: Array<Record<string, unknown>>;
}

export const posOrderListAction = defineAction<OrderListInput, OrderListOutput>({
  name: 'pos.order.list',
  module: 'pos',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'Lists branch-scoped POS orders with line items, payments, discounts, voids, and pagination.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'orders',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'pos.order.list');
    const rawLimit = optionalInt(obj, 'limit') ?? 100;
    const rawOffset = optionalInt(obj, 'offset') ?? 0;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      shift_id: optionalString(obj, 'shift_id'),
      status: optionalString(obj, 'status'),
      from_date: optionalString(obj, 'from_date'),
      to_date: optionalString(obj, 'to_date'),
      search: optionalString(obj, 'search'),
      limit: Math.max(1, Math.min(250, rawLimit)),
      offset: Math.max(0, rawOffset),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'orders_list',
  handler(ctx, input) {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (input.branch_id) {
      clauses.push('o.branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.shift_id) {
      clauses.push('o.shift_id = ?');
      params.push(input.shift_id);
    }
    if (input.status) {
      clauses.push('o.status = ?');
      params.push(input.status);
    }
    if (input.from_date) {
      clauses.push('substr(o.created_at, 1, 10) >= ?');
      params.push(input.from_date.slice(0, 10));
    }
    if (input.to_date) {
      clauses.push('substr(o.created_at, 1, 10) <= ?');
      params.push(input.to_date.slice(0, 10));
    }
    if (input.search) {
      const needle = `%${input.search.toLowerCase()}%`;
      clauses.push(
        '(lower(o.order_number) LIKE ? OR lower(COALESCE(o.customer_name, \'\')) LIKE ? OR lower(COALESCE(o.customer_phone, \'\')) LIKE ?)',
      );
      params.push(needle, needle, needle);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = ctx.db
      .prepare(`SELECT COUNT(*) AS cnt FROM orders o ${whereSql}`)
      .get(...params) as { cnt: number } | undefined;
    const totalCount = Number(countRow?.cnt ?? 0);

    const orderRows = ctx.db
      .prepare(
        `SELECT o.id, o.branch_id, o.shift_id, o.order_number, o.order_type, o.status,
                o.table_id, dt.table_code,
                o.customer_id, o.customer_name, o.customer_phone, o.delivery_address,
                o.subtotal_piasters, o.discount_piasters, o.service_charge_piasters,
                o.delivery_fee_piasters, o.tax_piasters, o.total_piasters, o.rounding_piasters,
                o.paid_piasters, o.amount_due_piasters, o.created_at, o.completed_at,
                u.name AS cashier_name
         FROM orders o
         LEFT JOIN users u ON u.id = o.created_by
         LEFT JOIN dining_tables dt ON dt.id = o.table_id
         ${whereSql}
         ORDER BY o.created_at DESC, o.rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, input.limit, input.offset) as unknown as Array<Record<string, unknown>>;

    const itemStmt = ctx.db.prepare(
      `SELECT oi.id, oi.item_id, i.name AS item_name, i.sku, oi.quantity,
              oi.unit_price_piasters, oi.modifiers_total_piasters, oi.line_total_piasters,
              oi.notes, oi.sent_to_prep, oi.voided_at
       FROM order_items oi
       JOIN items i ON i.id = oi.item_id
       WHERE oi.order_id = ?
       ORDER BY oi.rowid ASC`,
    );
    const itemModStmt = ctx.db.prepare(
      `SELECT m.name
       FROM order_item_modifiers oim
       JOIN modifiers m ON m.id = oim.modifier_id
       WHERE oim.order_item_id = ?
       ORDER BY oim.rowid ASC`,
    );
    const payStmt = ctx.db.prepare(
      `SELECT id, payment_method, payment_kind, amount_piasters, cash_tendered_piasters,
              change_piasters, reference_number, created_at
       FROM order_payments
       WHERE order_id = ?
       ORDER BY rowid ASC`,
    );
    const voidStmt = ctx.db.prepare(
      `SELECT id, void_type, restock, amount_piasters, reason, journal_entry_id, created_at
       FROM order_voids
       WHERE order_id = ?
       ORDER BY rowid ASC`,
    );

    const orders = orderRows.map((row) => {
      const orderId = String(row['id']);
      const rawItems = itemStmt.all(orderId) as Array<Record<string, unknown>>;
      const itemsWithMods = rawItems.map((it) => ({
        ...it,
        modifiers: (itemModStmt.all(String(it['id'])) as Array<{ name: string }>).map((m) => m.name),
      }));
      return {
        ...row,
        items: itemsWithMods,
        payments: payStmt.all(orderId),
        voids: voidStmt.all(orderId),
      };
    });

    return {
      total_count: totalCount,
      limit: input.limit,
      offset: input.offset,
      orders,
    };
  },
});
