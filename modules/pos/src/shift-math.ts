import type { DatabaseSync } from 'node:sqlite';
import { isV26SchemaApplied } from '@nexcore/database';

export interface ShiftExpectedTotals {
  shift_id: string;
  branch_id: string;
  opening_float_piasters: number;
  cash_sales_piasters: number;
  courier_settlements_piasters: number;
  cash_tips_piasters: number;
  drawer_topups_piasters: number;
  cash_tip_payouts_piasters: number;
  cash_refunds_piasters: number;
  drawer_expenses_piasters: number;
  posted_deposits_piasters: number;
  expected_cash_piasters: number;
  expected_card_piasters: number;
  expected_wallet_piasters: number;
  expected_instapay_piasters: number;
  cash_tolerance_piasters: number;
  electronic_tolerance_piasters: number;
}

/**
 * Computes exact shift expected totals using §3 item 4 integer formulas scoped strictly by shift_id.
 */
export function computeShiftExpectedTotals(
  db: DatabaseSync,
  shiftId: string,
): ShiftExpectedTotals {
  const shift = db
    .prepare('SELECT id, branch_id, opening_float_piasters FROM shifts WHERE id = ?')
    .get(shiftId) as
    | { id: string; branch_id: string; opening_float_piasters: number }
    | undefined;

  if (!shift) {
    throw new Error(`SHIFT_NOT_FOUND: '${shiftId}'`);
  }

  const sumPayment = (method: string, kind: string): number => {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(amount_piasters), 0) AS total
         FROM order_payments
         WHERE shift_id = ? AND payment_method = ? AND payment_kind = ?`,
      )
      .get(shiftId, method, kind) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  };

  const courierRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_piasters), 0) AS total
       FROM courier_settlements
       WHERE shift_id = ?`,
    )
    .get(shiftId) as { total: number } | undefined;
  const courierSettlements = Number(courierRow?.total ?? 0);

  const topupRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_piasters), 0) AS total
       FROM shift_events
       WHERE shift_id = ? AND event_type = 'drawer_topup'`,
    )
    .get(shiftId) as { total: number } | undefined;
  const drawerTopups = Number(topupRow?.total ?? 0);

  const tipPayoutRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_piasters), 0) AS total
       FROM tip_payouts
       WHERE shift_id = ? AND paid_from_account_role = 'cash_drawer'`,
    )
    .get(shiftId) as { total: number } | undefined;
  const cashTipPayouts = Number(tipPayoutRow?.total ?? 0);

  const v26Active = isV26SchemaApplied(db);
  const drawerExpenseRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_piasters), 0) AS total
       FROM expenses
       WHERE shift_id = ?
         AND paid_from_account_role = 'cash_drawer'${v26Active ? ' AND docstatus = 1' : ''}`,
    )
    .get(shiftId) as { total: number } | undefined;
  const drawerExpenses = Number(drawerExpenseRow?.total ?? 0);

  const postedDepositRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_piasters), 0) AS total
       FROM shift_deposits
       WHERE shift_id = ? AND status = 'posted'`,
    )
    .get(shiftId) as { total: number } | undefined;
  const postedDeposits = Number(postedDepositRow?.total ?? 0);

  const cashSales = sumPayment('cash', 'sale');
  const cashTips = sumPayment('cash', 'tip');
  const cashRefunds = sumPayment('cash', 'refund');

  const expectedCash =
    shift.opening_float_piasters +
    cashSales +
    courierSettlements +
    cashTips +
    drawerTopups -
    cashTipPayouts -
    cashRefunds -
    drawerExpenses -
    postedDeposits;

  const expectedCard =
    sumPayment('card', 'sale') + sumPayment('card', 'tip') - sumPayment('card', 'refund');
  const expectedWallet =
    sumPayment('wallet', 'sale') + sumPayment('wallet', 'tip') - sumPayment('wallet', 'refund');
  const expectedInstapay =
    sumPayment('instapay', 'sale') +
    sumPayment('instapay', 'tip') -
    sumPayment('instapay', 'refund');

  const cashTolerance = Math.min(
    1000,
    Math.max(300, Math.floor((Math.max(0, expectedCash) * 10) / 10000)),
  );

  return {
    shift_id: shiftId,
    branch_id: shift.branch_id,
    opening_float_piasters: shift.opening_float_piasters,
    cash_sales_piasters: cashSales,
    courier_settlements_piasters: courierSettlements,
    cash_tips_piasters: cashTips,
    drawer_topups_piasters: drawerTopups,
    cash_tip_payouts_piasters: cashTipPayouts,
    cash_refunds_piasters: cashRefunds,
    drawer_expenses_piasters: drawerExpenses,
    posted_deposits_piasters: postedDeposits,
    expected_cash_piasters: expectedCash,
    expected_card_piasters: expectedCard,
    expected_wallet_piasters: expectedWallet,
    expected_instapay_piasters: expectedInstapay,
    cash_tolerance_piasters: cashTolerance,
    electronic_tolerance_piasters: 5,
  };
}

/**
 * Enforces closeBlind prerequisites (§3 items 5 & 6):
 * 1) Blocks if any delivered COD payment in this shift still has settlement_status = 'pending'.
 *    In-transit orders ('out_for_delivery') remain in driver_custody and do not block close.
 * 2) Blocks if any financial outbox event on this shift is 'pending', 'processing', or 'dead_letter'.
 */
export function checkCloseBlindGuards(
  db: DatabaseSync,
  shiftId: string,
  options?: { skipFinancialOutboxCheck?: boolean },
): void {
  const unsettledCod = db
    .prepare(
      `SELECT o.id AS order_id, op.id AS payment_id, op.amount_piasters
       FROM order_payments op
       JOIN orders o ON o.id = op.order_id
       WHERE o.shift_id = ?
         AND op.payment_method = 'cod'
         AND op.settlement_status = 'pending'
         AND o.delivery_status = 'delivered'`,
    )
    .all(shiftId) as Array<{ order_id: string; payment_id: string; amount_piasters: number }>;

  if (unsettledCod.length > 0) {
    const ids = unsettledCod.map((row) => row.order_id).join(', ');
    throw new Error(
      `CLOSE_BLIND_BLOCKED_UNSETTLED_COD: shift '${shiftId}' has delivered unsettled COD order(s): ${ids}`,
    );
  }

  if (options?.skipFinancialOutboxCheck) {
    return;
  }

  const blockingOutbox = db
    .prepare(
      `SELECT id, event_type, status
       FROM event_outbox
       WHERE shift_id = ?
         AND event_type IN ('pos.sale_completed', 'pos.order.voided', 'accounting.sale_posted')
         AND status IN ('pending', 'processing', 'dead_letter')`,
    )
    .all(shiftId) as Array<{ id: string; event_type: string; status: string }>;

  if (blockingOutbox.length > 0) {
    const details = blockingOutbox.map((e) => `${e.id}(${e.event_type}:${e.status})`).join(', ');
    throw new Error(
      `CLOSE_BLIND_BLOCKED_FINANCIAL_OUTBOX: shift '${shiftId}' has unresolved financial outbox event(s): ${details}`,
    );
  }
}
