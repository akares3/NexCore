import type { DatabaseSync } from 'node:sqlite';
import { postBalancedJournalEntry, verifyAccountingChartIntegrity } from '@nexcore/accounting';
import { defineAction } from '@nexcore/core';
import {
  asRecord,
  newId,
  optionalBoolBit,
  optionalInt,
  optionalString,
  parseArrayInput,
  requireInt,
  requireManagerOrOwner,
  requireString,
  todayIsoDate,
  verifyUserPin,
} from '../helpers.js';

// ============================================================
// #65 pos.delivery.assignCourier
// ============================================================
export interface DeliveryAssignCourierInput {
  order_id: string;
  courier_user_id: string;
  delivery_status?: 'out_for_delivery' | 'delivered';
}

export interface DeliveryAssignCourierOutput {
  custody_id: string | null;
  order_id: string;
  shift_id: string;
  courier_user_id: string;
  order_status: 'out_with_courier';
  delivery_status: 'out_for_delivery' | 'delivered';
  custody_amount_piasters: number;
}

export const posDeliveryAssignCourierAction = defineAction<
  DeliveryAssignCourierInput,
  DeliveryAssignCourierOutput
>({
  name: 'pos.delivery.assignCourier',
  module: 'pos',
  permissionCode: 'pos.delivery.assign',
  description: 'Assign a delivery order to a courier and record COD driver_custody balance',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'order',
  validate(raw) {
    const obj = asRecord(raw, 'pos.delivery.assignCourier');
    const delStatus = optionalString(obj, 'delivery_status') ?? 'out_for_delivery';
    if (delStatus !== 'out_for_delivery' && delStatus !== 'delivered') {
      throw new Error(`Invalid delivery_status: '${delStatus}'`);
    }
    return {
      order_id: requireString(obj, 'order_id', 'pos.delivery.assignCourier'),
      courier_user_id: requireString(obj, 'courier_user_id', 'pos.delivery.assignCourier'),
      delivery_status: delStatus,
    };
  },
  getEntityId(input) {
    return input.order_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.delivery_assigned',
      aggregateType: 'order',
      aggregateId: output.order_id,
      shiftId: output.shift_id,
      payload: {
        order_id: output.order_id,
        courier_user_id: output.courier_user_id,
        custody_id: output.custody_id,
        custody_amount_piasters: output.custody_amount_piasters,
      },
    };
  },
  handler(ctx, input) {
    const order = ctx.db
      .prepare(
        `SELECT id, branch_id, shift_id, order_type, total_piasters, rounding_piasters
         FROM orders
         WHERE id = ?`,
      )
      .get(input.order_id) as
      | {
          id: string;
          branch_id: string;
          shift_id: string;
          order_type: string;
          total_piasters: number;
          rounding_piasters: number;
        }
      | undefined;

    if (!order) {
      throw new Error(`ORDER_NOT_FOUND: '${input.order_id}'`);
    }
    if (order.order_type !== 'delivery') {
      throw new Error(`ORDER_NOT_DELIVERY: '${order.id}' has order_type '${order.order_type}'`);
    }

    const courier = ctx.db
      .prepare('SELECT id, is_active FROM users WHERE id = ?')
      .get(input.courier_user_id) as { id: string; is_active: number } | undefined;
    if (!courier || courier.is_active !== 1) {
      throw new Error(`COURIER_NOT_FOUND_OR_INACTIVE: '${input.courier_user_id}'`);
    }

    const nowIso = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE orders
         SET courier_user_id = ?,
             delivery_status = ?,
             status = 'out_with_courier'
         WHERE id = ?`,
      )
      .run(input.courier_user_id, input.delivery_status ?? 'out_for_delivery', order.id);

    const custodyAmount = order.total_piasters + order.rounding_piasters;
    let custodyId: string | null = null;

    if (custodyAmount > 0) {
      const existingCustody = ctx.db
        .prepare('SELECT id FROM driver_custody WHERE order_id = ?')
        .get(order.id) as { id: string } | undefined;

      custodyId = existingCustody?.id ?? newId('dcust');
      ctx.db
        .prepare(
          `INSERT INTO driver_custody (
            id, courier_user_id, shift_id, order_id, amount_piasters, assigned_at, collected_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(order_id) DO UPDATE SET
            courier_user_id = excluded.courier_user_id,
            amount_piasters = excluded.amount_piasters,
            collected_at = COALESCE(excluded.collected_at, driver_custody.collected_at)`,
        )
        .run(
          custodyId,
          input.courier_user_id,
          order.shift_id,
          order.id,
          custodyAmount,
          nowIso,
          input.delivery_status === 'delivered' ? nowIso : null,
        );
    }

    return {
      custody_id: custodyId,
      order_id: order.id,
      shift_id: order.shift_id,
      courier_user_id: input.courier_user_id,
      order_status: 'out_with_courier',
      delivery_status: input.delivery_status ?? 'out_for_delivery',
      custody_amount_piasters: custodyAmount,
    };
  },
});

// ============================================================
// #66 pos.delivery.settleCourier
// ============================================================
export interface CourierSettlementLineInput {
  payment_id: string;
  collected_amount_piasters: number;
  tender_method: string;
  approved_by_user_id?: string;
  approver_pin?: string;
}

export interface DeliverySettleCourierInput {
  shift_id: string;
  courier_user_id: string;
  settlements: CourierSettlementLineInput[];
}

export interface DeliverySettleCourierOutput {
  shift_id: string;
  courier_user_id: string;
  settlement_ids: string[];
  shortage_ids: string[];
  total_collected_piasters: number;
  total_shortage_piasters: number;
  journal_entry_ids: string[];
}

export const posDeliverySettleCourierAction = defineAction<
  DeliverySettleCourierInput,
  DeliverySettleCourierOutput
>({
  name: 'pos.delivery.settleCourier',
  module: 'pos',
  permissionCode: 'pos.delivery.settle',
  description:
    'Settle COD payments from a courier (enforcing trg_settle_only_cod) and record shortages automatically for partial collections',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'courier_settlement',
  validate(raw) {
    const obj = asRecord(raw, 'pos.delivery.settleCourier');
    const rawList = parseArrayInput(
      obj['settlements'],
      'settlements',
      'pos.delivery.settleCourier',
    );
    if (rawList.length === 0) {
      throw new Error('pos.delivery.settleCourier.settlements must not be empty');
    }
    const settlements: CourierSettlementLineInput[] = rawList.map((item, idx) => {
      const rec = asRecord(item, `settlements[${idx}]`);
      const collected = requireInt(rec, 'collected_amount_piasters', `settlements[${idx}]`);
      if (collected < 0) {
        throw new Error(`settlements[${idx}].collected_amount_piasters must be >= 0`);
      }
      return {
        payment_id: requireString(rec, 'payment_id', `settlements[${idx}]`),
        collected_amount_piasters: collected,
        tender_method: requireString(rec, 'tender_method', `settlements[${idx}]`),
        approved_by_user_id: optionalString(rec, 'approved_by_user_id'),
        approver_pin: optionalString(rec, 'approver_pin'),
      };
    });
    return {
      shift_id: requireString(obj, 'shift_id', 'pos.delivery.settleCourier'),
      courier_user_id: requireString(obj, 'courier_user_id', 'pos.delivery.settleCourier'),
      settlements,
    };
  },
  getEntityId(input) {
    return `${input.shift_id}:${input.courier_user_id}`;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.courier_settled',
      aggregateType: 'courier_settlement',
      aggregateId: `${output.shift_id}:${output.courier_user_id}`,
      shiftId: output.shift_id,
      payload: {
        shift_id: output.shift_id,
        courier_user_id: output.courier_user_id,
        settlement_ids: output.settlement_ids,
        shortage_ids: output.shortage_ids,
        total_collected_piasters: output.total_collected_piasters,
        total_shortage_piasters: output.total_shortage_piasters,
      },
    };
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);
    const shift = ctx.db
      .prepare('SELECT id, branch_id, cashier_user_id FROM shifts WHERE id = ?')
      .get(input.shift_id) as
      | { id: string; branch_id: string; cashier_user_id: string }
      | undefined;

    if (!shift) {
      throw new Error(`SHIFT_NOT_FOUND: '${input.shift_id}'`);
    }

    const nowIso = new Date().toISOString();
    const settledBy = ctx.actorId ?? shift.cashier_user_id;
    const settlementIds: string[] = [];
    const shortageIds: string[] = [];
    const journalEntryIds: string[] = [];
    let totalCollected = 0;
    let totalShortage = 0;

    for (let i = 0; i < input.settlements.length; i += 1) {
      const line = input.settlements[i];
      if (!line) continue;

      const payRow = ctx.db
        .prepare(
          `SELECT op.id, op.order_id, op.payment_method, op.amount_piasters, op.settlement_status
           FROM order_payments op
           WHERE op.id = ?`,
        )
        .get(line.payment_id) as
        | {
            id: string;
            order_id: string;
            payment_method: string;
            amount_piasters: number;
            settlement_status: string;
          }
        | undefined;

      if (!payRow) {
        throw new Error(`PAYMENT_NOT_FOUND: '${line.payment_id}'`);
      }

      if (line.collected_amount_piasters > payRow.amount_piasters) {
        throw new Error(
          `COLLECTED_EXCEEDS_COD_AMOUNT: ${line.collected_amount_piasters} > ${payRow.amount_piasters}`,
        );
      }

      if (line.tender_method !== 'cod') {
        throw new Error(
          `SETTLEMENT_TENDER_MUST_BE_COD: got tender_method='${line.tender_method}'`,
        );
      }

      const settlementId = newId('cset');
      const settleAmountForRow =
        line.collected_amount_piasters > 0 ? line.collected_amount_piasters : payRow.amount_piasters;

      // Insert BEFORE pre-checking payRow.payment_method in TS so SQLite trigger trg_settle_only_cod enforces ABORT
      ctx.db
        .prepare(
          `INSERT INTO courier_settlements (
            id, shift_id, courier_user_id, order_id, payment_id,
            payment_method_snapshot, amount_piasters, accounting_status,
            idempotency_key, settled_by, settled_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?)`,
        )
        .run(
          settlementId,
          shift.id,
          input.courier_user_id,
          payRow.order_id,
          payRow.id,
          line.tender_method,
          line.collected_amount_piasters > 0 ? line.collected_amount_piasters : settleAmountForRow,
          ctx.dryRun ? `dry_cset_${ctx.idempotencyKey}:${i}` : `${ctx.idempotencyKey}:settle:${i}`,
          settledBy,
          nowIso,
        );

      // If zero collected was passed only to settle a 100% shortage, clean up dummy amount: handle collected === 0 via shortage only cleanly!
      if (line.collected_amount_piasters > 0) {
        const je = postBalancedJournalEntry(ctx.db, {
          branchId: shift.branch_id,
          entryDate: todayIsoDate(),
          description: `Courier COD settlement for order ${payRow.order_id}`,
          referenceType: 'courier_settlement',
          referenceId: settlementId,
          idempotencyKey: ctx.dryRun
            ? `dry_jecset_${ctx.idempotencyKey}:${i}`
            : `jecset_${ctx.idempotencyKey}:${i}`,
          createdBy: settledBy,
          lines: [
            {
              system_role: 'cash_drawer',
              debit_piasters: line.collected_amount_piasters,
              credit_piasters: 0,
              memo: `COD cash collected from courier ${input.courier_user_id}`,
            },
            {
              system_role: 'driver_custody',
              subledger_entity_type: 'courier',
              subledger_entity_id: input.courier_user_id,
              debit_piasters: 0,
              credit_piasters: line.collected_amount_piasters,
              memo: `Clear courier custody (${payRow.order_id})`,
            },
          ],
        });

        ctx.db
          .prepare('UPDATE courier_settlements SET journal_entry_id = ? WHERE id = ?')
          .run(je.journal_entry_id, settlementId);

        settlementIds.push(settlementId);
        journalEntryIds.push(je.journal_entry_id);
        totalCollected += line.collected_amount_piasters;
      } else {
        ctx.db.prepare('DELETE FROM courier_settlements WHERE id = ?').run(settlementId);
      }

      const shortageAmount = payRow.amount_piasters - line.collected_amount_piasters;
      if (shortageAmount > 0) {
        const shortageId = newId('cshort');
        const approverId =
          line.approved_by_user_id ?? ctx.overrideByUserId ?? (ctx.actorId ?? settledBy);
        requireManagerOrOwner(ctx.db, approverId, 'pos.delivery.settleCourier');
        if (line.approver_pin) {
          verifyUserPin(ctx.db, approverId, line.approver_pin);
        }
        const shortJe = postBalancedJournalEntry(ctx.db, {
          branchId: shift.branch_id,
          entryDate: todayIsoDate(),
          description: `Courier COD shortage on order ${payRow.order_id}`,
          referenceType: 'courier_shortage',
          referenceId: shortageId,
          idempotencyKey: ctx.dryRun
            ? `dry_jecshort_${ctx.idempotencyKey}:${i}`
            : `jecshort_${ctx.idempotencyKey}:${i}`,
          createdBy: approverId,
          lines: [
            {
              system_role: 'employee_shortage_receivable',
              subledger_entity_type: 'courier',
              subledger_entity_id: input.courier_user_id,
              debit_piasters: shortageAmount,
              credit_piasters: 0,
              memo: `Courier shortage receivable (${payRow.order_id})`,
            },
            {
              system_role: 'driver_custody',
              subledger_entity_type: 'courier',
              subledger_entity_id: input.courier_user_id,
              debit_piasters: 0,
              credit_piasters: shortageAmount,
              memo: `Clear uncollected driver custody (${payRow.order_id})`,
            },
          ],
        });

        ctx.db
          .prepare(
            `INSERT INTO courier_shortages (
              id, shift_id, courier_user_id, order_id, amount_piasters,
              approved_by_user_id, settled_at, settlement_payment_id,
              journal_entry_id, idempotency_key, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            shortageId,
            shift.id,
            input.courier_user_id,
            payRow.order_id,
            shortageAmount,
            approverId,
            nowIso,
            payRow.id,
            shortJe.journal_entry_id,
            ctx.dryRun
              ? `dry_cshort_${ctx.idempotencyKey}:${i}`
              : `${ctx.idempotencyKey}:short:${i}`,
            nowIso,
          );

        shortageIds.push(shortageId);
        journalEntryIds.push(shortJe.journal_entry_id);
        totalShortage += shortageAmount;
      }

      // Mark payment settled (note CHECK allows 'settled' only with non-null cod_collected_at)
      ctx.db
        .prepare(
          `UPDATE order_payments
           SET settlement_status = 'settled',
               cod_collected_at = ?
           WHERE id = ?`,
        )
        .run(nowIso, payRow.id);

      ctx.db
        .prepare(
          `UPDATE driver_custody
           SET collected_at = COALESCE(collected_at, ?),
               handed_over_at = ?
           WHERE order_id = ?`,
        )
        .run(nowIso, nowIso, payRow.order_id);

      ctx.db
        .prepare(
          `UPDATE orders
           SET delivery_status = 'delivered',
               status = 'completed'
           WHERE id = ?`,
        )
        .run(payRow.order_id);
    }

    return {
      shift_id: shift.id,
      courier_user_id: input.courier_user_id,
      settlement_ids: settlementIds,
      shortage_ids: shortageIds,
      total_collected_piasters: totalCollected,
      total_shortage_piasters: totalShortage,
      journal_entry_ids: journalEntryIds,
    };
  },
});

// ============================================================
// #67 pos.delivery.recordShortage
// ============================================================
export interface DeliveryRecordShortageInput {
  shift_id: string;
  courier_user_id: string;
  order_id: string;
  amount_piasters: number;
  manager_user_id: string;
  reason?: string;
}

export interface DeliveryRecordShortageOutput {
  shortage_id: string;
  void_id: string;
  shift_id: string;
  courier_user_id: string;
  order_id: string;
  amount_piasters: number;
  journal_entry_id: string;
}

export const posDeliveryRecordShortageAction = defineAction<
  DeliveryRecordShortageInput,
  DeliveryRecordShortageOutput
>({
  name: 'pos.delivery.recordShortage',
  module: 'pos',
  permissionCode: 'pos.delivery.shortage',
  description:
    'Record an approved courier shortage against employee_shortage_receivable clearing driver_custody',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'courier_shortage',
  validate(raw) {
    const obj = asRecord(raw, 'pos.delivery.recordShortage');
    const amount = requireInt(obj, 'amount_piasters', 'pos.delivery.recordShortage');
    if (amount <= 0) {
      throw new Error('pos.delivery.recordShortage.amount_piasters must be > 0');
    }
    return {
      shift_id: requireString(obj, 'shift_id', 'pos.delivery.recordShortage'),
      courier_user_id: requireString(obj, 'courier_user_id', 'pos.delivery.recordShortage'),
      order_id: requireString(obj, 'order_id', 'pos.delivery.recordShortage'),
      amount_piasters: amount,
      manager_user_id: requireString(obj, 'manager_user_id', 'pos.delivery.recordShortage'),
      reason: optionalString(obj, 'reason'),
    };
  },
  getEntityId(_input, output) {
    return output.shortage_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.courier_shortage_recorded',
      aggregateType: 'courier_shortage',
      aggregateId: output.shortage_id,
      shiftId: output.shift_id,
      payload: {
        shortage_id: output.shortage_id,
        order_id: output.order_id,
        courier_user_id: output.courier_user_id,
        amount_piasters: output.amount_piasters,
      },
    };
  },
  handler(ctx, input) {
    requireManagerOrOwner(ctx.db, input.manager_user_id, 'pos.delivery.recordShortage');

    const order = ctx.db
      .prepare('SELECT id, branch_id, order_number FROM orders WHERE id = ?')
      .get(input.order_id) as { id: string; branch_id: string; order_number: string } | undefined;
    if (!order) {
      throw new Error(`ORDER_NOT_FOUND: '${input.order_id}'`);
    }

    const shortageId = newId('cshort');
    const voidId = newId('void');
    const nowIso = new Date().toISOString();

    const je = postBalancedJournalEntry(ctx.db, {
      branchId: order.branch_id,
      entryDate: todayIsoDate(),
      description: `Approved courier shortage for order ${order.order_number}`,
      referenceType: 'courier_shortage',
      referenceId: shortageId,
      idempotencyKey: ctx.dryRun ? `dry_jecs_${ctx.idempotencyKey}` : `jecs_${ctx.idempotencyKey}`,
      createdBy: input.manager_user_id,
      lines: [
        {
          system_role: 'employee_shortage_receivable',
          subledger_entity_type: 'courier',
          subledger_entity_id: input.courier_user_id,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Courier shortage (${order.order_number})`,
        },
        {
          system_role: 'driver_custody',
          subledger_entity_type: 'courier',
          subledger_entity_id: input.courier_user_id,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `Clear custody (${order.order_number})`,
        },
      ],
    });

    const codPay = ctx.db
      .prepare(
        `SELECT id, amount_piasters
         FROM order_payments
         WHERE order_id = ? AND payment_method = 'cod' AND settlement_status = 'pending'
         LIMIT 1`,
      )
      .get(order.id) as { id: string; amount_piasters: number } | undefined;

    ctx.db
      .prepare(
        `INSERT INTO courier_shortages (
          id, shift_id, courier_user_id, order_id, amount_piasters,
          approved_by_user_id, settled_at, settlement_payment_id,
          journal_entry_id, idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        shortageId,
        input.shift_id,
        input.courier_user_id,
        order.id,
        input.amount_piasters,
        input.manager_user_id,
        nowIso,
        codPay?.id ?? null,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        nowIso,
      );

    ctx.db
      .prepare(
        `INSERT INTO order_voids (
          id, order_id, order_item_id, void_type, void_stage, restock,
          amount_piasters, reason, performed_by_user_id, approved_by_user_id,
          reversal_payment_id, journal_entry_id, idempotency_key, created_at
        ) VALUES (?, ?, NULL, 'courier_shortage', 'served', NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        voidId,
        order.id,
        input.amount_piasters,
        input.reason ?? 'Approved courier COD shortage',
        ctx.actorId ?? input.manager_user_id,
        input.manager_user_id,
        codPay?.id ?? null,
        je.journal_entry_id,
        ctx.dryRun ? `dry_v_${ctx.idempotencyKey}` : `v_${ctx.idempotencyKey}`,
        nowIso,
      );

    if (codPay && input.amount_piasters >= codPay.amount_piasters) {
      ctx.db
        .prepare(
          `UPDATE order_payments
           SET settlement_status = 'settled', cod_collected_at = ?
           WHERE id = ?`,
        )
        .run(nowIso, codPay.id);
      ctx.db
        .prepare('UPDATE driver_custody SET handed_over_at = ? WHERE order_id = ?')
        .run(nowIso, order.id);
      ctx.db
        .prepare("UPDATE orders SET delivery_status = 'delivered', status = 'completed' WHERE id = ?")
        .run(order.id);
    }

    return {
      shortage_id: shortageId,
      void_id: voidId,
      shift_id: input.shift_id,
      courier_user_id: input.courier_user_id,
      order_id: order.id,
      amount_piasters: input.amount_piasters,
      journal_entry_id: je.journal_entry_id,
    };
  },
});

// ============================================================
// #68 pos.aggregator.reconcile
// ============================================================
export interface AggregatorReconcileInput {
  branch_id: string;
  aggregator_name: string;
  gross_piasters: number;
  commission_piasters: number;
  reference: string;
  platform_fee_piasters?: number;
  period_start?: string;
  period_end?: string;
  settled_to_account_role?: 'bank_card_pos' | 'main_safe';
}

export interface AggregatorReconcileOutput {
  settlement_id: string;
  branch_id: string;
  aggregator_name: string;
  gross_piasters: number;
  commission_piasters: number;
  net_piasters: number;
  journal_entry_id: string;
}

export const posAggregatorReconcileAction = defineAction<
  AggregatorReconcileInput,
  AggregatorReconcileOutput
>({
  name: 'pos.aggregator.reconcile',
  module: 'pos',
  permissionCode: 'pos.aggregator.reconcile',
  description:
    'Reconcile delivery aggregator payout with gross vs net received and commission expense',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'aggregator_settlement',
  validate(raw) {
    const obj = asRecord(raw, 'pos.aggregator.reconcile');
    const gross = requireInt(obj, 'gross_piasters', 'pos.aggregator.reconcile');
    const commission = requireInt(obj, 'commission_piasters', 'pos.aggregator.reconcile');
    const platformFee = optionalInt(obj, 'platform_fee_piasters') ?? 0;
    if (gross < 0 || commission < 0 || platformFee < 0) {
      throw new Error('Aggregator settlement amounts must be >= 0');
    }
    if (commission + platformFee > gross) {
      throw new Error('commission + platform_fee cannot exceed gross_piasters');
    }
    const destRole = optionalString(obj, 'settled_to_account_role') ?? 'bank_card_pos';
    if (destRole !== 'bank_card_pos' && destRole !== 'main_safe') {
      throw new Error("settled_to_account_role must be 'bank_card_pos' or 'main_safe'");
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'pos.aggregator.reconcile'),
      aggregator_name: requireString(obj, 'aggregator_name', 'pos.aggregator.reconcile'),
      gross_piasters: gross,
      commission_piasters: commission,
      reference: requireString(obj, 'reference', 'pos.aggregator.reconcile'),
      platform_fee_piasters: platformFee,
      period_start: optionalString(obj, 'period_start'),
      period_end: optionalString(obj, 'period_end'),
      settled_to_account_role: destRole,
    };
  },
  getEntityId(_input, output) {
    return output.settlement_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.aggregator_reconciled',
      aggregateType: 'aggregator_settlement',
      aggregateId: output.settlement_id,
      payload: {
        settlement_id: output.settlement_id,
        branch_id: output.branch_id,
        aggregator_name: output.aggregator_name,
        net_piasters: output.net_piasters,
      },
    };
  },
  handler(ctx, input) {
    const settlementId = newId('agg');
    const platformFee = input.platform_fee_piasters ?? 0;
    const totalFee = input.commission_piasters + platformFee;
    const netPiasters = input.gross_piasters - totalFee;
    const today = todayIsoDate();
    const nowIso = new Date().toISOString();
    const destRole = input.settled_to_account_role ?? 'bank_card_pos';

    const jeLines: Array<{
      system_role: string;
      debit_piasters: number;
      credit_piasters: number;
      memo: string;
    }> = [];

    if (netPiasters > 0) {
      jeLines.push({
        system_role: destRole,
        debit_piasters: netPiasters,
        credit_piasters: 0,
        memo: `Aggregator payout ${input.aggregator_name} (${input.reference})`,
      });
    }
    if (totalFee > 0) {
      jeLines.push({
        system_role: 'aggregator_commission_expense',
        debit_piasters: totalFee,
        credit_piasters: 0,
        memo: `Aggregator commission ${input.aggregator_name}`,
      });
    }
    if (input.gross_piasters > 0) {
      jeLines.push({
        system_role: 'aggregator_receivable',
        debit_piasters: 0,
        credit_piasters: input.gross_piasters,
        memo: `Settle receivable ${input.aggregator_name}`,
      });
    }

    const je = postBalancedJournalEntry(ctx.db, {
      branchId: input.branch_id,
      entryDate: today,
      description: `Aggregator reconciliation: ${input.aggregator_name} (${input.reference})`,
      referenceType: 'aggregator_settlement',
      referenceId: settlementId,
      idempotencyKey: ctx.dryRun ? `dry_jeagg_${ctx.idempotencyKey}` : `jeagg_${ctx.idempotencyKey}`,
      createdBy: ctx.actorId ?? 'user_owner_default',
      lines: jeLines,
    });

    ctx.db
      .prepare(
        `INSERT INTO aggregator_settlements (
          id, branch_id, aggregator_name, period_start, period_end,
          gross_piasters, commission_piasters, platform_fee_piasters, net_piasters,
          reference, status, journal_entry_id, idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'matched', ?, ?, ?)`,
      )
      .run(
        settlementId,
        input.branch_id,
        input.aggregator_name,
        input.period_start ?? today,
        input.period_end ?? today,
        input.gross_piasters,
        input.commission_piasters,
        platformFee,
        netPiasters,
        input.reference,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        nowIso,
      );

    return {
      settlement_id: settlementId,
      branch_id: input.branch_id,
      aggregator_name: input.aggregator_name,
      gross_piasters: input.gross_piasters,
      commission_piasters: input.commission_piasters,
      net_piasters: netPiasters,
      journal_entry_id: je.journal_entry_id,
    };
  },
});

// ============================================================
// #69 pos.item.set86
// ============================================================
export interface ItemSet86Input {
  item_id: string;
  branch_id: string;
  is_available: 0 | 1;
  reason: 'sold_out' | 'manual_86' | 'restored';
  approved_by_user_id?: string;
}

export interface ItemSet86Output {
  item_id: string;
  branch_id: string;
  is_available: 0 | 1;
  reason: 'sold_out' | 'manual_86' | 'restored';
  approved_by_user_id: string | null;
}

export const posItemSet86Action = defineAction<ItemSet86Input, ItemSet86Output>({
  name: 'pos.item.set86',
  module: 'pos',
  permissionCode: 'inventory.availability.set',
  description:
    'Update item availability (86 / restored) protected by SQLite manager-approval triggers',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'item_availability',
  validate(raw) {
    const obj = asRecord(raw, 'pos.item.set86');
    const reason = requireString(obj, 'reason', 'pos.item.set86');
    if (reason !== 'sold_out' && reason !== 'manual_86' && reason !== 'restored') {
      throw new Error("pos.item.set86.reason must be 'sold_out', 'manual_86', or 'restored'");
    }
    const isAvailable = optionalBoolBit(obj, 'is_available', reason === 'restored' ? 1 : 0);
    return {
      item_id: requireString(obj, 'item_id', 'pos.item.set86'),
      branch_id: requireString(obj, 'branch_id', 'pos.item.set86'),
      is_available: isAvailable,
      reason,
      approved_by_user_id: optionalString(obj, 'approved_by_user_id'),
    };
  },
  getEntityId(input) {
    return `${input.branch_id}:${input.item_id}`;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'inventory.availability_changed',
      aggregateType: 'item_availability',
      aggregateId: `${output.branch_id}:${output.item_id}`,
      payload: {
        item_id: output.item_id,
        branch_id: output.branch_id,
        is_available: output.is_available,
        reason: output.reason,
      },
    };
  },
  handler(ctx, input) {
    const prev = ctx.db
      .prepare('SELECT reason FROM item_availability WHERE item_id = ? AND branch_id = ?')
      .get(input.item_id, input.branch_id) as { reason: string | null } | undefined;

    const nowIso = new Date().toISOString();
    const approverId = input.approved_by_user_id ?? ctx.overrideByUserId ?? null;
    const actorUser = ctx.actorId ?? approverId;

    // Direct UPSERT invokes trg_manual_86_requires_approval_insert / _update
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
        newId('avail'),
        input.item_id,
        input.branch_id,
        input.is_available,
        input.reason,
        ctx.actorType,
        actorUser,
        approverId,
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
        newId('avlog'),
        input.item_id,
        input.branch_id,
        input.reason,
        prev?.reason ?? null,
        ctx.actorType,
        approverId,
        actorUser,
        nowIso,
      );

    return {
      item_id: input.item_id,
      branch_id: input.branch_id,
      is_available: input.is_available,
      reason: input.reason,
      approved_by_user_id: approverId,
    };
  },
});

// ============================================================
// #70 pos.item.openOrdersImpact
// ============================================================
export interface ItemOpenOrdersImpactInput {
  branch_id: string;
  item_id: string;
}

export interface ItemOpenOrdersImpactOutput {
  branch_id: string;
  item_id: string;
  impacted_orders: Array<{
    order_id: string;
    order_number: string;
    status: string;
    quantity: number;
  }>;
  impacted_count: number;
}

export const posItemOpenOrdersImpactAction = defineAction<
  ItemOpenOrdersImpactInput,
  ItemOpenOrdersImpactOutput
>({
  name: 'pos.item.openOrdersImpact',
  module: 'pos',
  permissionCode: 'pos.order.read',
  description: 'List open POS orders containing a given item (e.g. for 86 impact check)',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'item',
  validate(raw) {
    const obj = asRecord(raw, 'pos.item.openOrdersImpact');
    return {
      branch_id: requireString(obj, 'branch_id', 'pos.item.openOrdersImpact'),
      item_id: requireString(obj, 'item_id', 'pos.item.openOrdersImpact'),
    };
  },
  getEntityId(input) {
    return `${input.branch_id}:${input.item_id}`;
  },
  handler(ctx, input) {
    const rows = ctx.db
      .prepare(
        `SELECT o.id AS order_id, o.order_number, o.status, SUM(oi.quantity) AS quantity
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.branch_id = ?
           AND oi.item_id = ?
           AND oi.voided_at IS NULL
           AND o.status IN ('open', 'on_hold', 'partially_paid')
         GROUP BY o.id, o.order_number, o.status
         ORDER BY o.created_at ASC`,
      )
      .all(input.branch_id, input.item_id) as Array<{
      order_id: string;
      order_number: string;
      status: string;
      quantity: number;
    }>;

    return {
      branch_id: input.branch_id,
      item_id: input.item_id,
      impacted_orders: rows,
      impacted_count: rows.length,
    };
  },
});

// ============================================================
// #71 pos.print.reprint
// ============================================================
export type ReprintDocType = 'receipt' | 'z_report' | 'kitchen_ticket';

export interface PrintReprintInput {
  print_job_id?: string;
  order_id?: string;
  document_type?: ReprintDocType;
  job_type?: ReprintDocType | 'customer_receipt';
  reason: string;
}

export interface PrintReprintOutput {
  print_job_id: string;
  source_print_job_id: string | null;
  order_id: string | null;
  document_type: 'reprint';
  round_number: number;
}

export const posPrintReprintAction = defineAction<PrintReprintInput, PrintReprintOutput>({
  name: 'pos.print.reprint',
  module: 'pos',
  permissionCode: 'pos.print.reprint',
  description: 'Queue a tracked reprint job referencing a source print job or order',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'print_job',
  validate(raw) {
    const obj = asRecord(raw, 'pos.print.reprint');
    const printJobId = optionalString(obj, 'print_job_id');
    const orderId = optionalString(obj, 'order_id');
    if (!printJobId && !orderId) {
      throw new Error('pos.print.reprint requires print_job_id or order_id');
    }
    const rawDocType =
      optionalString(obj, 'document_type') ?? optionalString(obj, 'job_type') ?? 'receipt';
    const docType: ReprintDocType =
      rawDocType === 'customer_receipt' ? 'receipt' : (rawDocType as ReprintDocType);
    if (docType !== 'receipt' && docType !== 'z_report' && docType !== 'kitchen_ticket') {
      throw new Error(
        "pos.print.reprint.document_type must be 'receipt', 'z_report', or 'kitchen_ticket'",
      );
    }
    return {
      print_job_id: printJobId,
      order_id: orderId,
      document_type: docType,
      reason: requireString(obj, 'reason', 'pos.print.reprint'),
    };
  },
  getEntityId(_input, output) {
    return output.print_job_id;
  },
  handler(ctx, input) {
    let src:
      | {
          id: string;
          order_id: string | null;
          ticket_id: string | null;
          printer_name: string;
          payload_json: string;
        }
      | undefined;

    if (input.print_job_id) {
      src = ctx.db
        .prepare('SELECT id, order_id, ticket_id, printer_name, payload_json FROM print_jobs WHERE id = ?')
        .get(input.print_job_id) as typeof src;
      if (!src) {
        throw new Error(`PRINT_JOB_NOT_FOUND: '${input.print_job_id}'`);
      }
    } else if (input.order_id) {
      const orderRow = ctx.db
        .prepare('SELECT id, order_number FROM orders WHERE id = ?')
        .get(input.order_id) as { id: string; order_number: string } | undefined;
      if (!orderRow) {
        throw new Error(`ORDER_NOT_FOUND: '${input.order_id}'`);
      }
      src = ctx.db
        .prepare(
          `SELECT id, order_id, ticket_id, printer_name, payload_json
           FROM print_jobs
           WHERE order_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT 1`,
        )
        .get(input.order_id) as typeof src;
    }

    const effectiveOrderId = src?.order_id ?? input.order_id ?? null;
    const effectiveTicketId = src?.ticket_id ?? null;
    const defaultPrinter =
      input.document_type === 'kitchen_ticket' ? 'prep_printer_1' : 'receipt_printer_1';
    const effectivePrinter = src?.printer_name ?? defaultPrinter;

    const nextRound = effectiveOrderId
      ? Number(
          (
            ctx.db
              .prepare(
                `SELECT COALESCE(MAX(round_number), 0) AS r
                 FROM print_jobs
                 WHERE order_id = ? AND document_type = 'reprint'`,
              )
              .get(effectiveOrderId) as { r: number } | undefined
          )?.r ?? 0,
        ) + 1
      : 1;

    const newJobId = newId('prt');
    const nowIso = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO print_jobs (
          id, order_id, ticket_id, round_number, printer_name, document_type,
          payload_json, status, source_print_job_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, 'reprint', ?, 'queued', ?, ?, ?, ?)`,
      )
      .run(
        newJobId,
        effectiveOrderId,
        effectiveTicketId,
        nextRound,
        effectivePrinter,
        JSON.stringify({
          reprint_of: src?.id ?? null,
          requested_document_type: input.document_type ?? 'receipt',
          reason: input.reason,
          original_payload: src?.payload_json ?? null,
        }),
        src?.id ?? null,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? 'user_owner_default',
        nowIso,
      );

    return {
      print_job_id: newJobId,
      source_print_job_id: src?.id ?? null,
      order_id: effectiveOrderId,
      document_type: 'reprint',
      round_number: nextRound,
    };
  },
});

// ============================================================
// #72 kds.ticket.list
// ============================================================
export interface KdsTicketListInput {
  branch_id: string;
  station?: 'bar' | 'kitchen';
}

export interface KdsTicketView {
  ticket_id: string;
  order_id: string;
  order_number: string;
  round_number: number;
  order_type: string;
  table_code: string | null;
  station: 'bar' | 'kitchen';
  status: string;
  items: Array<{
    ticket_item_id: string;
    order_item_id: string;
    item_id: string;
    item_name: string;
    quantity: number;
    notes: string | null;
    status: string;
    fired_at: string;
    ready_at: string | null;
  }>;
}

export interface KdsTicketListOutput {
  branch_id: string;
  station: string | null;
  tickets: KdsTicketView[];
}

export const kdsTicketListAction = defineAction<KdsTicketListInput, KdsTicketListOutput>({
  name: 'kds.ticket.list',
  module: 'kds',
  permissionCode: 'kds.ticket.read',
  description: 'List KDS kitchen/bar tickets and ticket items for a branch',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'kds.ticket.list');
    const station = optionalString(obj, 'station');
    if (station && station !== 'bar' && station !== 'kitchen') {
      throw new Error("kds.ticket.list.station must be 'bar' or 'kitchen'");
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'kds.ticket.list'),
      station: station as 'bar' | 'kitchen' | undefined,
    };
  },
  getEntityId(input) {
    return input.branch_id;
  },
  handler(ctx, input) {
    const ticketRows = (
      input.station
        ? ctx.db
            .prepare(
              `SELECT kt.id AS ticket_id, kt.order_id, kt.order_number, kt.round_number,
                      kt.order_type, kt.table_code, kt.station, kt.status
               FROM kds_tickets kt
               JOIN orders o ON o.id = kt.order_id
               WHERE o.branch_id = ? AND kt.station = ?
               ORDER BY kt.created_at ASC, kt.round_number ASC`,
            )
            .all(input.branch_id, input.station)
        : ctx.db
            .prepare(
              `SELECT kt.id AS ticket_id, kt.order_id, kt.order_number, kt.round_number,
                      kt.order_type, kt.table_code, kt.station, kt.status
               FROM kds_tickets kt
               JOIN orders o ON o.id = kt.order_id
               WHERE o.branch_id = ?
               ORDER BY kt.created_at ASC, kt.round_number ASC`,
            )
            .all(input.branch_id)
    ) as Array<{
      ticket_id: string;
      order_id: string;
      order_number: string;
      round_number: number;
      order_type: string;
      table_code: string | null;
      station: 'bar' | 'kitchen';
      status: string;
    }>;

    const itemStmt = ctx.db.prepare(
      `SELECT kti.id AS ticket_item_id, kti.order_item_id, oi.item_id, i.name AS item_name,
              oi.quantity, oi.notes, kti.status, kti.fired_at, kti.ready_at
       FROM kds_ticket_items kti
       JOIN order_items oi ON oi.id = kti.order_item_id
       JOIN items i ON i.id = oi.item_id
       WHERE kti.ticket_id = ?
       ORDER BY kti.rowid ASC`,
    );
    const modStmt = ctx.db.prepare(
      `SELECT m.name
       FROM order_item_modifiers oim
       JOIN modifiers m ON m.id = oim.modifier_id
       WHERE oim.order_item_id = ?
       ORDER BY oim.rowid ASC`,
    );

    const tickets: KdsTicketView[] = ticketRows.map((t) => {
      const rawItems = itemStmt.all(t.ticket_id) as Array<
        Omit<KdsTicketView['items'][number], 'modifiers'>
      >;
      return {
        ...t,
        items: rawItems.map((it) => ({
          ...it,
          modifiers: (modStmt.all(it.order_item_id) as Array<{ name: string }>).map((m) => m.name),
        })),
      };
    });

    return {
      branch_id: input.branch_id,
      station: input.station ?? null,
      tickets,
    };
  },
});

// ============================================================
// #73 kds.ticket.updateItemStatus
// ============================================================
export interface KdsTicketUpdateItemStatusInput {
  ticket_item_id: string;
  status: 'queued' | 'firing' | 'ready' | 'served' | 'voided';
}

export interface KdsTicketUpdateItemStatusOutput {
  ticket_item_id: string;
  ticket_id: string;
  item_status: 'queued' | 'firing' | 'ready' | 'served' | 'voided';
  ticket_status: string;
}

function rollupTicketStatus(db: DatabaseSync, ticketId: string): string {
  const rows = db
    .prepare('SELECT status FROM kds_ticket_items WHERE ticket_id = ?')
    .all(ticketId) as Array<{ status: string }>;

  if (rows.length === 0) return 'new';
  const statuses = rows.map((r) => r.status);
  let nextStatus = 'new';

  if (statuses.every((s) => s === 'voided')) {
    nextStatus = 'voided';
  } else if (statuses.every((s) => s === 'served' || s === 'voided')) {
    nextStatus = 'served';
  } else if (statuses.every((s) => s === 'ready' || s === 'served' || s === 'voided')) {
    nextStatus = 'ready';
  } else if (statuses.some((s) => s === 'firing' || s === 'ready' || s === 'served')) {
    nextStatus = 'preparing';
  }

  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE kds_tickets
     SET status = ?,
         started_at = CASE WHEN ? IN ('preparing', 'ready', 'served') AND started_at IS NULL THEN ? ELSE started_at END,
         ready_at = CASE WHEN ? IN ('ready', 'served') AND ready_at IS NULL THEN ? ELSE ready_at END
     WHERE id = ?`,
  ).run(nextStatus, nextStatus, nowIso, nextStatus, nowIso, ticketId);

  return nextStatus;
}

export const kdsTicketUpdateItemStatusAction = defineAction<
  KdsTicketUpdateItemStatusInput,
  KdsTicketUpdateItemStatusOutput
>({
  name: 'kds.ticket.updateItemStatus',
  module: 'kds',
  permissionCode: 'kds.ticket.update',
  description: 'Update KDS ticket item status and roll up parent ticket state',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'kds_ticket_item',
  validate(raw) {
    const obj = asRecord(raw, 'kds.ticket.updateItemStatus');
    const status = requireString(obj, 'status', 'kds.ticket.updateItemStatus');
    if (
      status !== 'queued' &&
      status !== 'firing' &&
      status !== 'ready' &&
      status !== 'served' &&
      status !== 'voided'
    ) {
      throw new Error(`Invalid KDS ticket item status: '${status}'`);
    }
    return {
      ticket_item_id: requireString(obj, 'ticket_item_id', 'kds.ticket.updateItemStatus'),
      status,
    };
  },
  getEntityId(input) {
    return input.ticket_item_id;
  },
  handler(ctx, input) {
    const existing = ctx.db
      .prepare('SELECT id, ticket_id FROM kds_ticket_items WHERE id = ?')
      .get(input.ticket_item_id) as { id: string; ticket_id: string } | undefined;

    if (!existing) {
      throw new Error(`KDS_TICKET_ITEM_NOT_FOUND: '${input.ticket_item_id}'`);
    }

    const nowIso = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE kds_ticket_items
         SET status = ?,
             ready_at = CASE WHEN ? = 'ready' AND ready_at IS NULL THEN ? ELSE ready_at END
         WHERE id = ?`,
      )
      .run(input.status, input.status, nowIso, existing.id);

    const parentStatus = rollupTicketStatus(ctx.db, existing.ticket_id);

    return {
      ticket_item_id: existing.id,
      ticket_id: existing.ticket_id,
      item_status: input.status,
      ticket_status: parentStatus,
    };
  },
});

// ============================================================
// #74 kds.ticket.recall
// ============================================================
export interface KdsTicketRecallInput {
  ticket_id: string;
  reason: string;
  target_status?: 'voided' | 'preparing';
}

export interface KdsTicketRecallOutput {
  ticket_id: string;
  order_id: string;
  status: 'voided' | 'preparing';
  reason: string;
}

export const kdsTicketRecallAction = defineAction<KdsTicketRecallInput, KdsTicketRecallOutput>({
  name: 'kds.ticket.recall',
  module: 'kds',
  permissionCode: 'kds.ticket.recall',
  description: 'Recall or cancel a KDS ticket (defaults to voided state per ticket lifecycle)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'kds_ticket',
  validate(raw) {
    const obj = asRecord(raw, 'kds.ticket.recall');
    const target = optionalString(obj, 'target_status') ?? 'voided';
    if (target !== 'voided' && target !== 'preparing') {
      throw new Error("kds.ticket.recall.target_status must be 'voided' or 'preparing'");
    }
    return {
      ticket_id: requireString(obj, 'ticket_id', 'kds.ticket.recall'),
      reason: requireString(obj, 'reason', 'kds.ticket.recall'),
      target_status: target,
    };
  },
  getEntityId(input) {
    return input.ticket_id;
  },
  handler(ctx, input) {
    const ticket = ctx.db
      .prepare('SELECT id, order_id, status FROM kds_tickets WHERE id = ?')
      .get(input.ticket_id) as { id: string; order_id: string; status: string } | undefined;

    if (!ticket) {
      throw new Error(`KDS_TICKET_NOT_FOUND: '${input.ticket_id}'`);
    }

    const nextStatus = input.target_status ?? 'voided';
    ctx.db
      .prepare('UPDATE kds_tickets SET status = ? WHERE id = ?')
      .run(nextStatus, ticket.id);

    ctx.db
      .prepare('UPDATE kds_ticket_items SET status = ? WHERE ticket_id = ?')
      .run(nextStatus === 'voided' ? 'voided' : 'firing', ticket.id);

    return {
      ticket_id: ticket.id,
      order_id: ticket.order_id,
      status: nextStatus,
      reason: input.reason,
    };
  },
});
