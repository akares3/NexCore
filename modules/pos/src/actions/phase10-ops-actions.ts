import crypto from 'node:crypto';
import { defineAction } from '@nexcore/core';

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
// 1. pos.table.list & pos.table.upsert (NexKitchen Floor Plan)
// ============================================================
export interface PosTableRow {
  id: string;
  branch_id: string;
  table_code: string;
  section_name: string;
  capacity: number;
  status: 'available' | 'occupied';
  current_order_id: string | null;
  order_number: string | null;
  order_total_piasters: number | null;
  amount_due_piasters: number | null;
  item_count: number;
  items: Array<{
    order_item_id: string;
    item_id: string;
    item_name: string;
    quantity: number;
    line_total_piasters: number;
  }>;
}

export const posTableListAction = defineAction<
  { branch_id: string },
  { branch_id: string; tables: PosTableRow[] }
>({
  name: 'pos.table.list',
  module: 'kds',
  permissionCode: 'pos.order.read',
  description: 'Lists dining tables and live dine-in order state for Floor Plan & Split/Merge.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'dining_tables',
  validate(raw) {
    const obj = asRecord(raw, 'pos.table.list');
    return { branch_id: requireString(obj, 'branch_id', 'pos.table.list') };
  },
  getEntityId: (input) => input.branch_id,
  handler(ctx, input) {
    const rows = ctx.db
      .prepare(
        `SELECT t.id,
                t.branch_id,
                t.table_code,
                t.section_name,
                t.capacity,
                t.status,
                t.current_order_id,
                o.order_number,
                o.total_piasters AS order_total_piasters,
                o.amount_due_piasters,
                (SELECT COALESCE(SUM(oi.quantity), 0)
                 FROM order_items oi
                 WHERE oi.order_id = t.current_order_id AND oi.voided_at IS NULL) AS item_count
         FROM dining_tables t
         LEFT JOIN orders o ON o.id = t.current_order_id
         WHERE t.branch_id = ?
         ORDER BY t.section_name ASC, t.table_code ASC`,
      )
      .all(input.branch_id) as Array<Omit<PosTableRow, 'items'>>;

    const itemsStmt = ctx.db.prepare(
      `SELECT oi.id AS order_item_id,
              oi.item_id,
              i.name AS item_name,
              oi.quantity,
              oi.line_total_piasters
       FROM order_items oi
       JOIN items i ON i.id = oi.item_id
       WHERE oi.order_id = ? AND oi.voided_at IS NULL
       ORDER BY oi.rowid ASC`,
    );

    return {
      branch_id: input.branch_id,
      tables: rows.map((t) => ({
        ...t,
        capacity: Number(t.capacity),
        item_count: Number(t.item_count),
        items: t.current_order_id
          ? (itemsStmt.all(t.current_order_id) as PosTableRow['items'])
          : [],
      })),
    };
  },
});

export interface PosTableUpsertInput {
  id?: string;
  branch_id: string;
  table_code: string;
  section_name: string;
  capacity: number;
}

export const posTableUpsertAction = defineAction<
  PosTableUpsertInput,
  { id: string; branch_id: string; table_code: string; section_name: string; capacity: number }
>({
  name: 'pos.table.upsert',
  module: 'kds',
  permissionCode: 'pos.order.create',
  additionalPermissionCodes: ['core.branch.manage'],
  description: 'Creates or updates a dining table for F&B floor plan management.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'dining_tables',
  validate(raw) {
    const obj = asRecord(raw, 'pos.table.upsert');
    const cap =
      typeof obj['capacity'] === 'number' && Number.isInteger(obj['capacity']) && obj['capacity'] >= 1
        ? obj['capacity']
        : 4;
    return {
      id: optionalString(obj, 'id'),
      branch_id: requireString(obj, 'branch_id', 'pos.table.upsert'),
      table_code: requireString(obj, 'table_code', 'pos.table.upsert'),
      section_name: optionalString(obj, 'section_name') ?? 'الصالة الرئيسية',
      capacity: cap,
    };
  },
  getEntityId: (_input, output) => output.id,
  handler(ctx, input) {
    const existing = input.id
      ? (ctx.db.prepare('SELECT id FROM dining_tables WHERE id = ?').get(input.id) as
          | { id: string }
          | undefined)
      : (ctx.db
          .prepare('SELECT id FROM dining_tables WHERE branch_id = ? AND table_code = ?')
          .get(input.branch_id, input.table_code) as { id: string } | undefined);

    if (existing) {
      ctx.db
        .prepare(
          `UPDATE dining_tables
           SET table_code = ?, section_name = ?, capacity = ?
           WHERE id = ?`,
        )
        .run(input.table_code, input.section_name, input.capacity, existing.id);
      return {
        id: existing.id,
        branch_id: input.branch_id,
        table_code: input.table_code,
        section_name: input.section_name,
        capacity: input.capacity,
      };
    }

    const id = input.id ?? `tbl_${crypto.randomUUID().slice(0, 8)}`;
    ctx.db
      .prepare(
        `INSERT INTO dining_tables (id, branch_id, table_code, section_name, capacity, status, current_order_id)
         VALUES (?, ?, ?, ?, ?, 'available', NULL)`,
      )
      .run(id, input.branch_id, input.table_code, input.section_name, input.capacity);
    return {
      id,
      branch_id: input.branch_id,
      table_code: input.table_code,
      section_name: input.section_name,
      capacity: input.capacity,
    };
  },
});

// ============================================================
// 2. pos.delivery.custodyList (Courier COD & Aggregators)
// ============================================================
export interface DeliveryCustodyListOutput {
  branch_id: string;
  open_custodies: Array<Record<string, unknown>>;
  settlements: Array<Record<string, unknown>>;
  shortages: Array<Record<string, unknown>>;
  aggregator_settlements: Array<Record<string, unknown>>;
  pending_aggregator_orders: Array<Record<string, unknown>>;
  couriers: Array<{ id: string; name: string }>;
}

export const posDeliveryCustodyListAction = defineAction<
  { branch_id: string },
  DeliveryCustodyListOutput
>({
  name: 'pos.delivery.custodyList',
  module: 'kds',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['pos.delivery.manage'],
  description: 'Lists branch-scoped courier COD custodies, settlements, shortages, and aggregator reconciliations.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'driver_custody',
  validate(raw) {
    const obj = asRecord(raw, 'pos.delivery.custodyList');
    return { branch_id: requireString(obj, 'branch_id', 'pos.delivery.custodyList') };
  },
  getEntityId: (input) => input.branch_id,
  handler(ctx, input) {
    const openCustodies = ctx.db
      .prepare(
        `SELECT dc.id, dc.courier_user_id, u.name AS courier_name,
                dc.shift_id, dc.order_id, o.order_number, o.total_piasters,
                o.delivery_address, o.customer_name, o.customer_phone,
                dc.amount_piasters, dc.assigned_at, dc.collected_at, dc.handed_over_at,
                (SELECT op.id
                 FROM order_payments op
                 WHERE op.order_id = dc.order_id
                   AND op.payment_method = 'cod'
                   AND op.payment_kind = 'sale'
                 ORDER BY op.rowid ASC
                 LIMIT 1) AS cod_payment_id
         FROM driver_custody dc
         JOIN shifts s ON s.id = dc.shift_id
         JOIN orders o ON o.id = dc.order_id
         JOIN users u ON u.id = dc.courier_user_id
         WHERE s.branch_id = ?
         ORDER BY dc.handed_over_at IS NOT NULL ASC, dc.assigned_at DESC
         LIMIT 100`,
      )
      .all(input.branch_id) as Array<Record<string, unknown>>;

    const settlements = ctx.db
      .prepare(
        `SELECT cs.id, cs.shift_id, cs.courier_user_id, u.name AS courier_name,
                cs.order_id, o.order_number, cs.amount_piasters, cs.accounting_status, cs.settled_at
         FROM courier_settlements cs
         JOIN shifts s ON s.id = cs.shift_id
         JOIN orders o ON o.id = cs.order_id
         JOIN users u ON u.id = cs.courier_user_id
         WHERE s.branch_id = ?
         ORDER BY cs.settled_at DESC
         LIMIT 50`,
      )
      .all(input.branch_id) as Array<Record<string, unknown>>;

    const shortages = ctx.db
      .prepare(
        `SELECT csh.id, csh.shift_id, csh.courier_user_id, u.name AS courier_name,
                csh.order_id, o.order_number, csh.amount_piasters, csh.created_at
         FROM courier_shortages csh
         JOIN shifts s ON s.id = csh.shift_id
         JOIN orders o ON o.id = csh.order_id
         JOIN users u ON u.id = csh.courier_user_id
         WHERE s.branch_id = ?
         ORDER BY csh.created_at DESC
         LIMIT 50`,
      )
      .all(input.branch_id) as Array<Record<string, unknown>>;

    const aggregatorSettlements = ctx.db
      .prepare(
        `SELECT id, branch_id, aggregator_name, period_start, period_end,
                gross_piasters, commission_piasters, platform_fee_piasters,
                net_piasters, reference, status, created_at
         FROM aggregator_settlements
         WHERE branch_id = ?
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .all(input.branch_id) as Array<Record<string, unknown>>;

    const pendingAggregatorOrders = ctx.db
      .prepare(
        `SELECT COALESCE(op.aggregator_name, o.aggregator_name, 'aggregator') AS aggregator_name,
                COUNT(DISTINCT o.id) AS order_count,
                COALESCE(SUM(op.amount_piasters), 0) AS gross_piasters
         FROM order_payments op
         JOIN orders o ON o.id = op.order_id
         WHERE o.branch_id = ?
           AND op.payment_method = 'aggregator_app'
           AND op.payment_kind = 'sale'
           AND op.settlement_status <> 'settled'
         GROUP BY COALESCE(op.aggregator_name, o.aggregator_name, 'aggregator')`,
      )
      .all(input.branch_id) as Array<Record<string, unknown>>;

    const couriers = ctx.db
      .prepare(
        `SELECT u.id, u.name
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1
           AND r.code IN ('courier', 'cashier', 'manager', 'owner')
           AND (u.branch_id IS NULL OR u.branch_id = ?)
         ORDER BY CASE WHEN r.code = 'courier' THEN 0 ELSE 1 END, u.name ASC`,
      )
      .all(input.branch_id) as Array<{ id: string; name: string }>;

    return {
      branch_id: input.branch_id,
      open_custodies: openCustodies,
      settlements,
      shortages,
      aggregator_settlements: aggregatorSettlements,
      pending_aggregator_orders: pendingAggregatorOrders,
      couriers,
    };
  },
});

// ============================================================
// 3. pos.shift.zReportSummary (Preserves Blind Close for Cashier)
// ============================================================
export interface ShiftZReportSummaryOutput {
  shift: Record<string, unknown>;
  blind_masked: boolean;
  payment_totals: {
    cash_piasters: number | null;
    card_piasters: number | null;
    wallet_piasters: number | null;
    instapay_piasters: number | null;
    cod_piasters: number | null;
    aggregator_piasters: number | null;
    refunds_piasters: number | null;
    tips_piasters: number | null;
  };
  channel_totals: {
    dine_in_piasters: number | null;
    takeaway_piasters: number | null;
    delivery_piasters: number | null;
    aggregator_piasters: number | null;
    delivery_fees_piasters: number | null;
    service_charge_piasters: number | null;
    discounts_piasters: number | null;
    paid_orders_count: number | null;
    voided_orders_count: number | null;
    open_orders_count: number | null;
  };
  deposits: Array<Record<string, unknown>>;
  tip_payouts: Array<Record<string, unknown>>;
  expenses: Array<Record<string, unknown>>;
  device_z_reports: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
}

export const posShiftZReportSummaryAction = defineAction<
  { shift_id: string },
  ShiftZReportSummaryOutput
>({
  name: 'pos.shift.zReportSummary',
  module: 'pos',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'Returns detailed Shift Z-Report breakdown while strictly enforcing Blind Close masking for cashiers and open shifts.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'shifts',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.zReportSummary');
    return { shift_id: requireString(obj, 'shift_id', 'pos.shift.zReportSummary') };
  },
  getEntityId: (input) => input.shift_id,
  handler(ctx, input) {
    let isCashierActor = false;
    if (ctx.actorType === 'user' && ctx.actorId) {
      const roleRow = ctx.db
        .prepare(
          `SELECT r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ?`,
        )
        .get(ctx.actorId) as { role_code: string } | undefined;
      isCashierActor = roleRow?.role_code === 'cashier';
    }

    const shiftRow = ctx.db
      .prepare(
        `SELECT s.*, u.name AS cashier_name, b.name AS branch_name, d.name AS device_name
         FROM shifts s
         JOIN users u ON u.id = s.cashier_user_id
         JOIN branches b ON b.id = s.branch_id
         JOIN devices d ON d.id = s.device_id
         WHERE s.id = ?`,
      )
      .get(input.shift_id) as Record<string, unknown> | undefined;

    if (!shiftRow) {
      throw new Error(`SHIFT_NOT_FOUND: '${input.shift_id}'`);
    }

    const blindMasked = isCashierActor || shiftRow['status'] === 'open';
    const maskedShift = blindMasked
      ? {
          ...shiftRow,
          expected_cash_piasters: null,
          expected_card_piasters: null,
          expected_wallet_piasters: null,
          expected_instapay_piasters: null,
          variance_cash_piasters: null,
          variance_card_piasters: null,
          variance_wallet_piasters: null,
          variance_instapay_piasters: null,
          z_report_mismatch_piasters: null,
        }
      : shiftRow;

    const deposits = ctx.db
      .prepare(
        `SELECT id, to_account_role, amount_piasters, status, created_at
         FROM shift_deposits WHERE shift_id = ? ORDER BY created_at ASC`,
      )
      .all(input.shift_id) as Array<Record<string, unknown>>;

    const tipPayouts = ctx.db
      .prepare(
        `SELECT id, paid_from_account_role, payment_method, amount_piasters, recipient_notes, created_at
         FROM tip_payouts WHERE shift_id = ? ORDER BY created_at ASC`,
      )
      .all(input.shift_id) as Array<Record<string, unknown>>;

    const expenses = ctx.db
      .prepare(
        `SELECT e.id, ec.name AS category_name, e.amount_piasters, e.paid_from_account_role, e.notes, e.created_at
         FROM expenses e
         JOIN expense_categories ec ON ec.id = e.category_id
         WHERE e.shift_id = ?
         ORDER BY e.created_at ASC`,
      )
      .all(input.shift_id) as Array<Record<string, unknown>>;

    const deviceZReports = ctx.db
      .prepare(
        `SELECT id, device_id, report_date, total_card_piasters, total_wallet_piasters,
                total_instapay_piasters, reference, correction_reason, created_at
         FROM device_z_reports WHERE shift_id = ? ORDER BY created_at ASC`,
      )
      .all(input.shift_id) as Array<Record<string, unknown>>;

    const events = ctx.db
      .prepare(
        `SELECT se.id, se.event_type, se.amount_piasters, se.to_account_role, se.notes, se.created_at,
                u.name AS actor_name
         FROM shift_events se
         LEFT JOIN users u ON u.id = se.created_by
         WHERE se.shift_id = ?
         ORDER BY se.created_at ASC`,
      )
      .all(input.shift_id) as Array<Record<string, unknown>>;

    let paymentTotals: ShiftZReportSummaryOutput['payment_totals'] = {
      cash_piasters: null,
      card_piasters: null,
      wallet_piasters: null,
      instapay_piasters: null,
      cod_piasters: null,
      aggregator_piasters: null,
      refunds_piasters: null,
      tips_piasters: null,
    };

    if (!blindMasked) {
      const payRows = ctx.db
        .prepare(
          `SELECT payment_method, payment_kind, COALESCE(SUM(amount_piasters), 0) AS total
           FROM order_payments
           WHERE shift_id = ?
           GROUP BY payment_method, payment_kind`,
        )
        .all(input.shift_id) as Array<{
        payment_method: string;
        payment_kind: 'sale' | 'tip' | 'refund';
        total: number;
      }>;

      const acc = {
        cash_piasters: 0,
        card_piasters: 0,
        wallet_piasters: 0,
        instapay_piasters: 0,
        cod_piasters: 0,
        aggregator_piasters: 0,
        refunds_piasters: 0,
        tips_piasters: 0,
      };
      for (const pr of payRows) {
        const amt = Number(pr.total);
        if (pr.payment_kind === 'refund') {
          acc.refunds_piasters += amt;
        } else if (pr.payment_kind === 'tip') {
          acc.tips_piasters += amt;
        } else {
          if (pr.payment_method === 'cash') acc.cash_piasters += amt;
          else if (pr.payment_method === 'card') acc.card_piasters += amt;
          else if (pr.payment_method === 'wallet') acc.wallet_piasters += amt;
          else if (pr.payment_method === 'instapay') acc.instapay_piasters += amt;
          else if (pr.payment_method === 'cod') acc.cod_piasters += amt;
          else if (pr.payment_method === 'aggregator_app') acc.aggregator_piasters += amt;
        }
      }
      paymentTotals = acc;
    }

    let channelTotals: ShiftZReportSummaryOutput['channel_totals'] = {
      dine_in_piasters: null,
      takeaway_piasters: null,
      delivery_piasters: null,
      aggregator_piasters: null,
      delivery_fees_piasters: null,
      service_charge_piasters: null,
      discounts_piasters: null,
      paid_orders_count: null,
      voided_orders_count: null,
      open_orders_count: null,
    };

    if (!blindMasked) {
      const ordRows = ctx.db
        .prepare(
          `SELECT order_type, status, total_piasters, delivery_fee_piasters,
                  service_charge_piasters, discount_piasters
           FROM orders
           WHERE shift_id = ?`,
        )
        .all(input.shift_id) as Array<{
        order_type: string;
        status: string;
        total_piasters: number;
        delivery_fee_piasters: number;
        service_charge_piasters: number;
        discount_piasters: number;
      }>;
      const ch = {
        dine_in_piasters: 0,
        takeaway_piasters: 0,
        delivery_piasters: 0,
        aggregator_piasters: 0,
        delivery_fees_piasters: 0,
        service_charge_piasters: 0,
        discounts_piasters: 0,
        paid_orders_count: 0,
        voided_orders_count: 0,
        open_orders_count: 0,
      };
      for (const o of ordRows) {
        if (o.status === 'voided_before_prep' || o.status === 'voided_after_prep' || o.status === 'refunded') {
          ch.voided_orders_count += 1;
          continue;
        }
        if (o.status === 'open' || o.status === 'on_hold') {
          ch.open_orders_count += 1;
          continue;
        }
        ch.paid_orders_count += 1;
        const tot = Number(o.total_piasters);
        if (o.order_type === 'dine_in') ch.dine_in_piasters += tot;
        else if (o.order_type === 'delivery') ch.delivery_piasters += tot;
        else if (o.order_type === 'aggregator') ch.aggregator_piasters += tot;
        else ch.takeaway_piasters += tot;
        ch.delivery_fees_piasters += Number(o.delivery_fee_piasters);
        ch.service_charge_piasters += Number(o.service_charge_piasters);
        ch.discounts_piasters += Number(o.discount_piasters);
      }
      channelTotals = ch;
    }

    return {
      shift: maskedShift,
      blind_masked: blindMasked,
      payment_totals: paymentTotals,
      channel_totals: channelTotals,
      deposits,
      tip_payouts: tipPayouts,
      expenses,
      device_z_reports: deviceZReports,
      events,
    };
  },
});
