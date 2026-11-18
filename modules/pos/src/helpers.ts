import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  calculateFiveStepTaxAndService,
  resolveBranchTaxPolicy,
  type OrderChannelType,
} from '@nexcore/accounting';
import { verifyPinOrPassword } from '@nexcore/core';

export type VoidStage = 'before_prep' | 'after_prep' | 'served';
export type PaymentMethod = 'cash' | 'card' | 'wallet' | 'instapay' | 'cod' | 'aggregator_app';

export function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

export function requireString(obj: Record<string, unknown>, field: string, actionName: string): string {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`${actionName}.${field} must be a non-empty string`);
  }
  return val.trim();
}

export function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  const trimmed = val.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function requireInt(obj: Record<string, unknown>, field: string, actionName: string): number {
  const raw = obj[field];
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${actionName}.${field} must be an integer`);
  }
  return parsed;
}

export function optionalInt(obj: Record<string, unknown>, field: string): number | undefined {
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

export function optionalBoolBit(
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

export function requireBit(obj: Record<string, unknown>, field: string, actionName: string): 0 | 1 {
  const raw = obj[field];
  if (raw === true || raw === 1 || raw === '1' || raw === 'true') return 1;
  if (raw === false || raw === 0 || raw === '0' || raw === 'false') return 0;
  throw new Error(`${actionName}.${field} must be 0 or 1`);
}

export function parseArrayInput(raw: unknown, field: string, actionName: string): unknown[] {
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

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Verifies that a user exists, is active, and holds the 'owner' or 'manager' role.
 */
export function requireManagerOrOwner(
  db: DatabaseSync,
  userId: string,
  contextLabel: string,
): { id: string; role_code: string; name: string } {
  const row = db
    .prepare(
      `SELECT u.id, u.name, u.is_active, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(userId) as
    | { id: string; name: string; is_active: number; role_code: string }
    | undefined;

  if (!row || row.is_active !== 1 || (row.role_code !== 'owner' && row.role_code !== 'manager')) {
    throw new Error(
      `MANAGER_APPROVAL_REQUIRED: ${contextLabel} requires an active owner or manager approval (got '${userId}')`,
    );
  }
  return { id: row.id, role_code: row.role_code, name: row.name };
}

/**
 * Verifies a user's PIN using the Phase 1 Argon2id password/PIN verifier.
 */
export function verifyUserPin(db: DatabaseSync, userId: string, rawPin: string): void {
  const row = db
    .prepare('SELECT id, is_active, pin_code_hash FROM users WHERE id = ?')
    .get(userId) as { id: string; is_active: number; pin_code_hash: string } | undefined;

  if (!row || row.is_active !== 1) {
    throw new Error(`USER_NOT_FOUND_OR_INACTIVE: '${userId}'`);
  }
  if (!verifyPinOrPassword(rawPin, row.pin_code_hash)) {
    throw new Error(`INVALID_PIN: PIN verification failed for user '${userId}'`);
  }
}

/**
 * Generates a globally unique sequential human-readable order number.
 */
export function generateNextOrderNumber(db: DatabaseSync): string {
  const dateCompact = todayIsoDate().replaceAll('-', '');
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM orders')
    .get() as { cnt: number } | undefined;
  let seq = Number(countRow?.cnt ?? 0) + 1;
  let candidate = `ORD-${dateCompact}-${String(seq).padStart(6, '0')}`;
  while (
    db.prepare('SELECT 1 FROM orders WHERE order_number = ?').get(candidate) !== undefined
  ) {
    seq += 1;
    candidate = `ORD-${dateCompact}-${String(seq).padStart(6, '0')}`;
  }
  return candidate;
}

/**
 * Resolves the default prep warehouse for a branch.
 */
export function getDefaultPrepWarehouseId(db: DatabaseSync, branchId: string): string {
  const preferred = db
    .prepare(
      `SELECT id
       FROM warehouses
       WHERE branch_id = ? AND is_active = 1
       ORDER BY is_default_prep_warehouse DESC, id ASC
       LIMIT 1`,
    )
    .get(branchId) as { id: string } | undefined;

  if (!preferred) {
    throw new Error(`WAREHOUSE_NOT_FOUND: no active prep warehouse for branch '${branchId}'`);
  }
  return preferred.id;
}

/**
 * Maps a POS payment method to its corresponding ledger system_role.
 */
export function paymentMethodToAccountRole(
  method: PaymentMethod,
):
  | 'cash_drawer'
  | 'bank_card_pos'
  | 'mobile_wallet'
  | 'instapay'
  | 'driver_custody'
  | 'aggregator_receivable' {
  switch (method) {
    case 'cash':
      return 'cash_drawer';
    case 'card':
      return 'bank_card_pos';
    case 'wallet':
      return 'mobile_wallet';
    case 'instapay':
      return 'instapay';
    case 'cod':
      return 'driver_custody';
    case 'aggregator_app':
      return 'aggregator_receivable';
  }
}

/**
 * Derives void_stage automatically from line prep flags and KDS ticket item status.
 * Manual overrides are never trusted by POS void commands.
 */
export function deriveVoidStage(
  db: DatabaseSync,
  orderId: string,
  orderItemId?: string,
): VoidStage {
  const items = (
    orderItemId
      ? db
          .prepare('SELECT id, sent_to_prep FROM order_items WHERE id = ? AND order_id = ?')
          .all(orderItemId, orderId)
      : db
          .prepare('SELECT id, sent_to_prep FROM order_items WHERE order_id = ? AND voided_at IS NULL')
          .all(orderId)
  ) as Array<{ id: string; sent_to_prep: number }>;

  if (items.length === 0) {
    return 'before_prep';
  }

  let hasSentToPrep = false;
  for (const item of items) {
    if (item.sent_to_prep === 1) {
      hasSentToPrep = true;
    }
    const ticketItems = db
      .prepare('SELECT status FROM kds_ticket_items WHERE order_item_id = ?')
      .all(item.id) as Array<{ status: string }>;

    for (const ti of ticketItems) {
      if (ti.status === 'served') {
        return 'served';
      }
      if (ti.status === 'queued' || ti.status === 'firing' || ti.status === 'ready') {
        hasSentToPrep = true;
      }
    }
  }

  return hasSentToPrep ? 'after_prep' : 'before_prep';
}

export interface RecalculatedOrderSummary {
  order_id: string;
  subtotal_piasters: number;
  discount_piasters: number;
  service_charge_piasters: number;
  tax_piasters: number;
  total_piasters: number;
  amount_due_piasters: number;
  calculated_food_cost_piasters: number;
}

interface ActiveOrderItemRow {
  id: string;
  line_total_piasters: number;
  vat_applicable: 0 | 1;
  tax_rate_bps: number;
  tax_policy_id: string;
  line_food_cost_milli_piasters: number;
}

/**
 * Recomputes order totals strictly from each line's snapshotted tax_policy_id,
 * tax_rate_bps, and vat_applicable via @nexcore/accounting's 5-step engine.
 */
export function recalculateOrderTotals(db: DatabaseSync, orderId: string): RecalculatedOrderSummary {
  const order = db
    .prepare(
      `SELECT id, branch_id, order_type, tax_policy_id, discount_piasters,
              delivery_fee_piasters, rounding_piasters, paid_piasters
       FROM orders
       WHERE id = ?`,
    )
    .get(orderId) as
    | {
        id: string;
        branch_id: string;
        order_type: OrderChannelType;
        tax_policy_id: string;
        discount_piasters: number;
        delivery_fee_piasters: number;
        rounding_piasters: number;
        paid_piasters: number;
      }
    | undefined;

  if (!order) {
    throw new Error(`ORDER_NOT_FOUND: '${orderId}'`);
  }

  const activeItems = db
    .prepare(
      `SELECT id, line_total_piasters, vat_applicable, tax_rate_bps,
              tax_policy_id, line_food_cost_milli_piasters
       FROM order_items
       WHERE order_id = ? AND voided_at IS NULL
       ORDER BY rowid ASC`,
    )
    .all(orderId) as unknown as ActiveOrderItemRow[];

  if (activeItems.length === 0) {
    const emptyTotal = order.delivery_fee_piasters;
    const due = Math.max(0, emptyTotal + order.rounding_piasters - order.paid_piasters);
    db.prepare(
      `UPDATE orders
       SET subtotal_piasters = 0,
           service_charge_piasters = 0,
           tax_piasters = 0,
           total_piasters = ?,
           amount_due_piasters = ?,
           calculated_food_cost_piasters = 0
       WHERE id = ?`,
    ).run(emptyTotal, due, orderId);

    return {
      order_id: orderId,
      subtotal_piasters: 0,
      discount_piasters: order.discount_piasters,
      service_charge_piasters: 0,
      tax_piasters: 0,
      total_piasters: emptyTotal,
      amount_due_piasters: due,
      calculated_food_cost_piasters: 0,
    };
  }

  const lineNetsBeforeDiscount = activeItems.map((item) => {
    const linePolicy = resolveBranchTaxPolicy(db, order.branch_id, item.tax_policy_id);
    if (linePolicy.price_includes_tax === 1 && item.vat_applicable === 1 && item.tax_rate_bps > 0) {
      return Math.round((item.line_total_piasters * 10000) / (10000 + item.tax_rate_bps));
    }
    return item.line_total_piasters;
  });

  const subtotalBeforeDiscount = lineNetsBeforeDiscount.reduce((acc, v) => acc + v, 0);
  const effectiveDiscount = Math.min(order.discount_piasters, subtotalBeforeDiscount);

  let remainingDiscount = effectiveDiscount;
  let totalService = 0;
  let totalTax = 0;
  let totalFoodCostMilli = 0;

  const updateLineStmt = db.prepare(
    `UPDATE order_items
     SET line_service_piasters = ?, line_tax_piasters = ?
     WHERE id = ?`,
  );

  for (let idx = 0; idx < activeItems.length; idx += 1) {
    const item = activeItems[idx];
    const lineNet = lineNetsBeforeDiscount[idx] ?? 0;
    if (!item) continue;

    let lineDiscount = 0;
    if (effectiveDiscount > 0 && subtotalBeforeDiscount > 0) {
      if (idx === activeItems.length - 1) {
        lineDiscount = remainingDiscount;
      } else {
        lineDiscount = Math.round((effectiveDiscount * lineNet) / subtotalBeforeDiscount);
        lineDiscount = Math.min(lineDiscount, lineNet, remainingDiscount);
        remainingDiscount -= lineDiscount;
      }
    }

    const linePolicy = resolveBranchTaxPolicy(db, order.branch_id, item.tax_policy_id);
    const effectiveRateBps = item.vat_applicable === 1 ? item.tax_rate_bps : 0;

    const lineBreakdown = calculateFiveStepTaxAndService({
      order_type: order.order_type,
      policy: {
        ...linePolicy,
        tax_rate_bps: effectiveRateBps,
      },
      subtotal_piasters: lineNet,
      is_net_subtotal: true,
      discount_piasters: lineDiscount,
    });

    updateLineStmt.run(
      lineBreakdown.step3_service_charge_piasters,
      lineBreakdown.step4_vat_piasters,
      item.id,
    );

    totalService += lineBreakdown.step3_service_charge_piasters;
    totalTax += lineBreakdown.step4_vat_piasters;
    totalFoodCostMilli += item.line_food_cost_milli_piasters;
  }

  const netAfterDiscount = subtotalBeforeDiscount - effectiveDiscount;
  const totalPiasters =
    netAfterDiscount + totalService + totalTax + order.delivery_fee_piasters;
  const amountDue = Math.max(0, totalPiasters + order.rounding_piasters - order.paid_piasters);
  const foodCostPiasters = Math.round(totalFoodCostMilli / 1000);

  db.prepare(
    `UPDATE orders
     SET subtotal_piasters = ?,
         discount_piasters = ?,
         service_charge_piasters = ?,
         tax_piasters = ?,
         total_piasters = ?,
         amount_due_piasters = ?,
         calculated_food_cost_piasters = ?
     WHERE id = ?`,
  ).run(
    subtotalBeforeDiscount,
    effectiveDiscount,
    totalService,
    totalTax,
    totalPiasters,
    amountDue,
    foodCostPiasters,
    orderId,
  );

  return {
    order_id: orderId,
    subtotal_piasters: subtotalBeforeDiscount,
    discount_piasters: effectiveDiscount,
    service_charge_piasters: totalService,
    tax_piasters: totalTax,
    total_piasters: totalPiasters,
    amount_due_piasters: amountDue,
    calculated_food_cost_piasters: foodCostPiasters,
  };
}

/**
 * Generates a unique prefixed UUID identifier.
 */
export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}
