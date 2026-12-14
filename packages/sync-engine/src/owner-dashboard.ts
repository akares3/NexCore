import type { DatabaseSync } from 'node:sqlite';
import { isV26SchemaApplied } from '@nexcore/database';
import { computeShiftExpectedTotals } from '@nexcore/pos';
import type {
  CourierSettlementSyncPayload,
  ExpenseSyncPayload,
  JournalEntrySyncPayload,
  OrderSyncPayload,
  OwnerBranchSummary,
  OwnerParityMismatch,
  OwnerParityReport,
  PaymentSyncPayload,
  ShiftDepositSyncPayload,
  ShiftEventSyncPayload,
  ShiftSyncPayload,
  StoredCloudSyncRecord,
  TipPayoutSyncPayload,
} from './types.js';

interface LocalOrderRow {
  status: string;
  subtotal_piasters: number;
  discount_piasters: number;
  service_charge_piasters: number;
  delivery_fee_piasters: number;
  tax_piasters: number;
  rounding_piasters: number;
  total_piasters: number;
  tip_piasters: number;
}

interface LocalPaymentKindSumRow {
  payment_method: string;
  payment_kind: string;
  total: number;
}

interface LocalExpenseSumRow {
  total_expenses: number;
  drawer_expenses: number;
}

interface LocalShiftRow {
  id: string;
  status: string;
}

interface LocalVatGlRow {
  vat_output_net: number;
  vat_input_net: number;
}

type NumericSummaryField = Exclude<keyof OwnerBranchSummary, 'branch_id'>;

const NUMERIC_PARITY_FIELDS: readonly NumericSummaryField[] = [
  'completed_orders_count',
  'refunded_orders_count',
  'voided_orders_count',
  'gross_sales_subtotal_piasters',
  'discounts_piasters',
  'service_charge_piasters',
  'delivery_fee_piasters',
  'order_vat_piasters',
  'rounding_piasters',
  'completed_orders_total_piasters',
  'tips_piasters',
  'sales_payments_total_piasters',
  'tip_payments_total_piasters',
  'refund_payments_total_piasters',
  'net_collected_piasters',
  'expenses_total_piasters',
  'drawer_expenses_piasters',
  'shifts_total_count',
  'closed_shifts_count',
  'open_shifts_count',
  'expected_cash_total_piasters',
  'expected_card_total_piasters',
  'expected_wallet_total_piasters',
  'expected_instapay_total_piasters',
  'open_shift_expected_cash_piasters',
  'total_sales_piasters',
  'cash_sales_piasters',
  'card_sales_piasters',
  'wallet_sales_piasters',
  'instapay_sales_piasters',
  'total_tax_piasters',
  'total_discount_piasters',
  'gl_vat_output_net_piasters',
  'gl_vat_input_net_piasters',
  'gl_net_vat_payable_piasters',
];

function accumulatePaymentBreakdown(
  summary: OwnerBranchSummary,
  method: string,
  kind: string,
  amount: number,
): void {
  if (kind === 'sale') {
    summary.sales_payments_total_piasters += amount;
  } else if (kind === 'tip') {
    summary.tip_payments_total_piasters += amount;
  } else if (kind === 'refund') {
    summary.refund_payments_total_piasters += amount;
  }

  const delta = kind === 'sale' ? amount : kind === 'refund' ? -amount : 0;
  if (delta !== 0) {
    if (method === 'cash') summary.cash_sales_piasters += delta;
    else if (method === 'card') summary.card_sales_piasters += delta;
    else if (method === 'wallet') summary.wallet_sales_piasters += delta;
    else if (method === 'instapay') summary.instapay_sales_piasters += delta;
  }
}

function createEmptySummary(branchId: string): OwnerBranchSummary {
  return {
    branch_id: branchId,
    completed_orders_count: 0,
    refunded_orders_count: 0,
    voided_orders_count: 0,
    gross_sales_subtotal_piasters: 0,
    discounts_piasters: 0,
    service_charge_piasters: 0,
    delivery_fee_piasters: 0,
    order_vat_piasters: 0,
    rounding_piasters: 0,
    completed_orders_total_piasters: 0,
    tips_piasters: 0,
    sales_payments_total_piasters: 0,
    tip_payments_total_piasters: 0,
    refund_payments_total_piasters: 0,
    net_collected_piasters: 0,
    expenses_total_piasters: 0,
    drawer_expenses_piasters: 0,
    shifts_total_count: 0,
    closed_shifts_count: 0,
    open_shifts_count: 0,
    expected_cash_total_piasters: 0,
    expected_card_total_piasters: 0,
    expected_wallet_total_piasters: 0,
    expected_instapay_total_piasters: 0,
    open_shift_expected_cash_piasters: 0,
    total_sales_piasters: 0,
    cash_sales_piasters: 0,
    card_sales_piasters: 0,
    wallet_sales_piasters: 0,
    instapay_sales_piasters: 0,
    total_tax_piasters: 0,
    total_discount_piasters: 0,
    gl_vat_output_net_piasters: 0,
    gl_vat_input_net_piasters: 0,
    gl_net_vat_payable_piasters: 0,
  };
}

/**
 * Formats integer piasters into an exact EGP string without floating-point arithmetic.
 */
export function formatPiastersAsEgp(piasters: number): string {
  const safeInt = Math.trunc(piasters);
  const sign = safeInt < 0 ? '-' : '';
  const abs = Math.abs(safeInt);
  const pounds = Math.trunc(abs / 100);
  const remPiasters = abs % 100;
  return `${sign}${pounds}.${String(remPiasters).padStart(2, '0')} EGP`;
}

/**
 * Computes exact branch KPIs directly from local SQLite POS & Accounting tables (in integer piasters).
 */
export function computeLocalOwnerBranchSummary(
  db: DatabaseSync,
  branchId: string,
): OwnerBranchSummary {
  const summary = createEmptySummary(branchId);

  const orders = db
    .prepare(
      `SELECT status, subtotal_piasters, discount_piasters, service_charge_piasters,
              delivery_fee_piasters, tax_piasters, rounding_piasters, total_piasters, tip_piasters
       FROM orders
       WHERE branch_id = ? AND status NOT IN ('split_parent', 'merged')`,
    )
    .all(branchId) as unknown as LocalOrderRow[];

  for (const ord of orders) {
    if (ord.status === 'completed') {
      summary.completed_orders_count += 1;
      summary.gross_sales_subtotal_piasters += ord.subtotal_piasters;
      summary.discounts_piasters += ord.discount_piasters;
      summary.service_charge_piasters += ord.service_charge_piasters;
      summary.delivery_fee_piasters += ord.delivery_fee_piasters;
      summary.order_vat_piasters += ord.tax_piasters;
      summary.rounding_piasters += ord.rounding_piasters;
      summary.completed_orders_total_piasters += ord.total_piasters;
      summary.tips_piasters += ord.tip_piasters;
    } else if (ord.status === 'refunded') {
      summary.refunded_orders_count += 1;
    } else if (ord.status === 'voided_before_prep' || ord.status === 'voided_after_prep') {
      summary.voided_orders_count += 1;
    }
  }

  summary.total_sales_piasters = summary.completed_orders_total_piasters;
  summary.total_tax_piasters = summary.order_vat_piasters;
  summary.total_discount_piasters = summary.discounts_piasters;

  const paymentSums = db
    .prepare(
      `SELECT p.payment_method, p.payment_kind, COALESCE(SUM(p.amount_piasters), 0) AS total
       FROM order_payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.branch_id = ?
       GROUP BY p.payment_method, p.payment_kind`,
    )
    .all(branchId) as unknown as LocalPaymentKindSumRow[];

  for (const row of paymentSums) {
    accumulatePaymentBreakdown(summary, row.payment_method, row.payment_kind, Number(row.total));
  }
  summary.net_collected_piasters =
    summary.sales_payments_total_piasters +
    summary.tip_payments_total_piasters -
    summary.refund_payments_total_piasters;

  const v26Active = isV26SchemaApplied(db);
  const expRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(amount_piasters), 0) AS total_expenses,
         COALESCE(SUM(CASE WHEN paid_from_account_role = 'cash_drawer' THEN amount_piasters ELSE 0 END), 0) AS drawer_expenses
       FROM expenses
       WHERE branch_id = ?${v26Active ? ' AND docstatus = 1' : ''}`,
    )
    .get(branchId) as unknown as LocalExpenseSumRow | undefined;

  summary.expenses_total_piasters = Number(expRow?.total_expenses ?? 0);
  summary.drawer_expenses_piasters = Number(expRow?.drawer_expenses ?? 0);

  const shifts = db
    .prepare('SELECT id, status FROM shifts WHERE branch_id = ?')
    .all(branchId) as unknown as LocalShiftRow[];

  summary.shifts_total_count = shifts.length;
  for (const sh of shifts) {
    const shiftExpected = computeShiftExpectedTotals(db, sh.id);
    if (sh.status === 'closed') {
      summary.closed_shifts_count += 1;
    } else {
      summary.open_shifts_count += 1;
      summary.open_shift_expected_cash_piasters += shiftExpected.expected_cash_piasters;
    }
    summary.expected_cash_total_piasters += shiftExpected.expected_cash_piasters;
    summary.expected_card_total_piasters += shiftExpected.expected_card_piasters;
    summary.expected_wallet_total_piasters += shiftExpected.expected_wallet_piasters;
    summary.expected_instapay_total_piasters += shiftExpected.expected_instapay_piasters;
  }

  const vatGlRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN a.system_role = 'vat_output_payable' THEN jl.credit_piasters - jl.debit_piasters ELSE 0 END), 0) AS vat_output_net,
         COALESCE(SUM(CASE WHEN a.system_role = 'vat_input_receivable' THEN jl.debit_piasters - jl.credit_piasters ELSE 0 END), 0) AS vat_input_net
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.branch_id = ?`,
    )
    .get(branchId) as unknown as LocalVatGlRow | undefined;

  summary.gl_vat_output_net_piasters = Number(vatGlRow?.vat_output_net ?? 0);
  summary.gl_vat_input_net_piasters = Number(vatGlRow?.vat_input_net ?? 0);
  summary.gl_net_vat_payable_piasters =
    summary.gl_vat_output_net_piasters - summary.gl_vat_input_net_piasters;

  return summary;
}

/**
 * Pure read-only Owner Dashboard aggregation derived solely from cloud-synced records (no SQLite access, no new business logic).
 */
export function computeCloudOwnerBranchSummary(
  cloudRecords: readonly StoredCloudSyncRecord[],
  branchId: string,
): OwnerBranchSummary {
  const sorted = [...cloudRecords].sort((a, b) => a.stored_seq - b.stored_seq);

  const shiftsById = new Map<string, ShiftSyncPayload>();
  const ordersById = new Map<string, OrderSyncPayload>();
  const paymentsById = new Map<string, PaymentSyncPayload>();
  const depositsById = new Map<string, ShiftDepositSyncPayload>();
  const eventsById = new Map<string, ShiftEventSyncPayload>();
  const tipPayoutsById = new Map<string, TipPayoutSyncPayload>();
  const settlementsById = new Map<string, CourierSettlementSyncPayload>();
  const expensesById = new Map<string, ExpenseSyncPayload>();
  const journalsById = new Map<string, JournalEntrySyncPayload>();

  for (const rec of sorted) {
    if (rec.action_name === 'sync.shift.upsert') {
      const payload = JSON.parse(rec.payload_json) as ShiftSyncPayload;
      if (payload.branch_id === branchId) {
        shiftsById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.order.upsert') {
      const payload = JSON.parse(rec.payload_json) as OrderSyncPayload;
      if (payload.branch_id === branchId) {
        ordersById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.payment.append') {
      const payload = JSON.parse(rec.payload_json) as PaymentSyncPayload;
      if (payload.branch_id === branchId) {
        paymentsById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.shift_deposit.upsert') {
      const payload = JSON.parse(rec.payload_json) as ShiftDepositSyncPayload;
      if (payload.branch_id === branchId) {
        depositsById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.shift_event.append') {
      const payload = JSON.parse(rec.payload_json) as ShiftEventSyncPayload;
      if (payload.branch_id === branchId) {
        eventsById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.tip_payout.append') {
      const payload = JSON.parse(rec.payload_json) as TipPayoutSyncPayload;
      if (payload.branch_id === branchId) {
        tipPayoutsById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.courier_settlement.append') {
      const payload = JSON.parse(rec.payload_json) as CourierSettlementSyncPayload;
      if (payload.branch_id === branchId) {
        settlementsById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.expense.append') {
      const payload = JSON.parse(rec.payload_json) as ExpenseSyncPayload;
      if (payload.branch_id === branchId) {
        expensesById.set(payload.id, payload);
      }
    } else if (rec.action_name === 'sync.journal_entry.append') {
      const payload = JSON.parse(rec.payload_json) as JournalEntrySyncPayload;
      if (payload.branch_id === branchId) {
        journalsById.set(payload.id, payload);
      }
    }
  }

  const summary = createEmptySummary(branchId);

  for (const ord of ordersById.values()) {
    if (ord.status === 'split_parent' || ord.status === 'merged') {
      continue;
    }
    if (ord.status === 'completed') {
      summary.completed_orders_count += 1;
      summary.gross_sales_subtotal_piasters += ord.subtotal_piasters;
      summary.discounts_piasters += ord.discount_piasters;
      summary.service_charge_piasters += ord.service_charge_piasters;
      summary.delivery_fee_piasters += ord.delivery_fee_piasters;
      summary.order_vat_piasters += ord.tax_piasters;
      summary.rounding_piasters += ord.rounding_piasters;
      summary.completed_orders_total_piasters += ord.total_piasters;
      summary.tips_piasters += ord.tip_piasters;
    } else if (ord.status === 'refunded') {
      summary.refunded_orders_count += 1;
    } else if (ord.status === 'voided_before_prep' || ord.status === 'voided_after_prep') {
      summary.voided_orders_count += 1;
    }
  }

  summary.total_sales_piasters = summary.completed_orders_total_piasters;
  summary.total_tax_piasters = summary.order_vat_piasters;
  summary.total_discount_piasters = summary.discounts_piasters;

  for (const pay of paymentsById.values()) {
    accumulatePaymentBreakdown(summary, pay.payment_method, pay.payment_kind, pay.amount_piasters);
  }
  summary.net_collected_piasters =
    summary.sales_payments_total_piasters +
    summary.tip_payments_total_piasters -
    summary.refund_payments_total_piasters;

  for (const exp of expensesById.values()) {
    summary.expenses_total_piasters += exp.amount_piasters;
    if (exp.paid_from_account_role === 'cash_drawer') {
      summary.drawer_expenses_piasters += exp.amount_piasters;
    }
  }

  summary.shifts_total_count = shiftsById.size;
  for (const sh of shiftsById.values()) {
    if (sh.status === 'closed') {
      summary.closed_shifts_count += 1;
    } else {
      summary.open_shifts_count += 1;
    }

    let expectedCash = sh.opening_float_piasters;
    let expectedCard = 0;
    let expectedWallet = 0;
    let expectedInstapay = 0;

    for (const pay of paymentsById.values()) {
      if (pay.shift_id !== sh.id) continue;
      if (pay.payment_method === 'cash') {
        if (pay.payment_kind === 'sale' || pay.payment_kind === 'tip') {
          expectedCash += pay.amount_piasters;
        } else if (pay.payment_kind === 'refund') {
          expectedCash -= pay.amount_piasters;
        }
      } else if (pay.payment_method === 'card') {
        if (pay.payment_kind === 'sale' || pay.payment_kind === 'tip') {
          expectedCard += pay.amount_piasters;
        } else if (pay.payment_kind === 'refund') {
          expectedCard -= pay.amount_piasters;
        }
      } else if (pay.payment_method === 'wallet') {
        if (pay.payment_kind === 'sale' || pay.payment_kind === 'tip') {
          expectedWallet += pay.amount_piasters;
        } else if (pay.payment_kind === 'refund') {
          expectedWallet -= pay.amount_piasters;
        }
      } else if (pay.payment_method === 'instapay') {
        if (pay.payment_kind === 'sale' || pay.payment_kind === 'tip') {
          expectedInstapay += pay.amount_piasters;
        } else if (pay.payment_kind === 'refund') {
          expectedInstapay -= pay.amount_piasters;
        }
      }
    }

    for (const cs of settlementsById.values()) {
      if (cs.shift_id === sh.id) {
        expectedCash += cs.amount_piasters;
      }
    }

    for (const ev of eventsById.values()) {
      if (ev.shift_id === sh.id && ev.event_type === 'drawer_topup') {
        expectedCash += ev.amount_piasters;
      }
    }

    for (const tp of tipPayoutsById.values()) {
      if (tp.shift_id === sh.id && tp.paid_from_account_role === 'cash_drawer') {
        expectedCash -= tp.amount_piasters;
      }
    }

    for (const exp of expensesById.values()) {
      if (exp.shift_id === sh.id && exp.paid_from_account_role === 'cash_drawer') {
        expectedCash -= exp.amount_piasters;
      }
    }

    for (const dep of depositsById.values()) {
      if (dep.shift_id === sh.id && dep.status === 'posted') {
        expectedCash -= dep.amount_piasters;
      }
    }

    if (sh.status !== 'closed') {
      summary.open_shift_expected_cash_piasters += expectedCash;
    }
    summary.expected_cash_total_piasters += expectedCash;
    summary.expected_card_total_piasters += expectedCard;
    summary.expected_wallet_total_piasters += expectedWallet;
    summary.expected_instapay_total_piasters += expectedInstapay;
  }

  for (const je of journalsById.values()) {
    for (const ln of je.lines) {
      if (ln.system_role === 'vat_output_payable') {
        summary.gl_vat_output_net_piasters += ln.credit_piasters - ln.debit_piasters;
      } else if (ln.system_role === 'vat_input_receivable') {
        summary.gl_vat_input_net_piasters += ln.debit_piasters - ln.credit_piasters;
      }
    }
  }
  summary.gl_net_vat_payable_piasters =
    summary.gl_vat_output_net_piasters - summary.gl_vat_input_net_piasters;

  return summary;
}

/**
 * Verifies exact zero-piaster parity across every KPI between local SQLite totals and cloud-synced Owner totals.
 */
export function verifyOwnerDashboardParity(
  local: OwnerBranchSummary,
  cloud: OwnerBranchSummary,
): OwnerParityReport {
  if (local.branch_id !== cloud.branch_id) {
    return {
      ok: false,
      branch_id: local.branch_id,
      checked_fields: NUMERIC_PARITY_FIELDS.length,
      mismatches: [
        {
          field: 'branch_id_mismatch',
          local_value: 1,
          cloud_value: 0,
          diff: -1,
        },
      ],
    };
  }

  const mismatches: OwnerParityMismatch[] = [];
  for (const field of NUMERIC_PARITY_FIELDS) {
    const localVal = local[field];
    const cloudVal = cloud[field];
    if (localVal !== cloudVal) {
      mismatches.push({
        field,
        local_value: localVal,
        cloud_value: cloudVal,
        diff: cloudVal - localVal,
      });
    }
  }

  return {
    ok: mismatches.length === 0,
    branch_id: local.branch_id,
    checked_fields: NUMERIC_PARITY_FIELDS.length,
    mismatches,
  };
}
