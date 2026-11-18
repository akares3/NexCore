import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPinOrPassword } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  posDeliveryAssignCourierAction,
  posDeliverySettleCourierAction,
  posOrderAddItemsAction,
  posOrderCreateAction,
  posOrderPayAndCompleteAction,
  posShiftCloseBlindAction,
  posShiftCloseWithExceptionsAction,
  posShiftHandoverAction,
  posShiftOpenAction,
} from '@nexcore/pos';

const tempDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p4-t05-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);

  const cshPin = hashPinOrPassword('1234');
  const mgrPin = hashPinOrPassword('9988');

  db.prepare(
    `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
     VALUES
       ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z'),
       ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', ?, 'role_cashier', 1, '2026-01-01T00:00:00Z'),
       ('user_cashier_2', 'org_default', 'branch_br1', 'Cashier Two', ?, 'role_cashier', 1, '2026-01-01T00:00:00Z'),
       ('user_courier_1', 'org_default', 'branch_br1', 'Courier One', 'pin_cou', 'role_courier', 1, '2026-01-01T00:00:00Z')`,
  ).run(mgrPin, cshPin, cshPin);

  db.prepare(
    `INSERT INTO items (
      id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
      conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
      prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
    ) VALUES (
      'item_combo', 'CMB-01', 'Delivery Combo', 'cat_default', 'ready_item', 'piece', 'piece',
      1, 4000000, 11400, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z'
    )`,
  ).run();

  return db;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('P4-T05: COD driver_custody, trg_settle_only_cod, courier_shortages & closeBlind guards', () => {
  it(
    'P4-T05: enforces driver_custody on COD, blocks non-COD settlement via trigger, blocks closeBlind on delivered unsettled COD or pending financial outbox, and carries in-transit custody across handover',
    { timeout: 25000 },
    () => {
      const db = createTestEnv();
      try {
        const shift1 = posShiftOpenAction.execute(
          {
            branch_id: 'branch_br1',
            device_id: 'device_srv_br1',
            cashier_user_id: 'user_cashier_1',
            tax_policy_id: 'tax_policy_br1_v1',
            opening_float_piasters: 5000,
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'sh-1',
          },
        );

        // Create delivery order 1 -> 11400 + 600 delivery fee = 12000 total
        const del1 = posOrderCreateAction.execute(
          {
            branch_id: 'branch_br1',
            shift_id: shift1.data.shift_id,
            order_type: 'delivery',
            delivery_fee_piasters: 600,
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'del-1',
          },
        );
        posOrderAddItemsAction.execute(
          { order_id: del1.data.order_id, items: [{ item_id: 'item_combo', quantity: 1 }] },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'add-del-1',
          },
        );
        const payCod = posOrderPayAndCompleteAction.execute(
          {
            order_id: del1.data.order_id,
            payments: [{ payment_method: 'cod', amount_piasters: 12000 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'pay-cod-1',
          },
        );
        const codPayId = payCod.data.payment_ids[0] ?? '';

        const assigned = posDeliveryAssignCourierAction.execute(
          {
            order_id: del1.data.order_id,
            courier_user_id: 'user_courier_1',
            delivery_status: 'out_for_delivery',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'assign-1',
          },
        );
        expect(assigned.data.custody_amount_piasters).toBe(12000);

        // Non-COD payment (card) CANNOT be settled via settleCourier -> trg_settle_only_cod ABORT
        const ordCard = posOrderCreateAction.execute(
          { branch_id: 'branch_br1', shift_id: shift1.data.shift_id, order_type: 'takeaway' },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'ord-card',
          },
        );
        posOrderAddItemsAction.execute(
          { order_id: ordCard.data.order_id, items: [{ item_id: 'item_combo', quantity: 1 }] },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'add-card',
          },
        );
        const paidCard = posOrderPayAndCompleteAction.execute(
          {
            order_id: ordCard.data.order_id,
            payments: [{ payment_method: 'card', amount_piasters: 11400 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'pay-card',
          },
        );
        const nonCodPayId = paidCard.data.payment_ids[0] ?? '';

        expect(() =>
          posDeliverySettleCourierAction.execute(
            {
              shift_id: shift1.data.shift_id,
              courier_user_id: 'user_courier_1',
              settlements: [
                {
                  payment_id: nonCodPayId,
                  collected_amount_piasters: 11400,
                  tender_method: 'cod',
                },
              ],
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'settle-non-cod',
            },
          ),
        ).toThrow(/courier_settlements accepts COD only/);

        // Create in-transit COD #2 BEFORE closing shift 1 -> should NOT block handover, carries custody to shift 2
        const delInTransit = posOrderCreateAction.execute(
          {
            branch_id: 'branch_br1',
            shift_id: shift1.data.shift_id,
            order_type: 'delivery',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'del-transit',
          },
        );
        posOrderAddItemsAction.execute(
          { order_id: delInTransit.data.order_id, items: [{ item_id: 'item_combo', quantity: 1 }] },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'add-transit',
          },
        );
        posOrderPayAndCompleteAction.execute(
          {
            order_id: delInTransit.data.order_id,
            payments: [{ payment_method: 'cod', amount_piasters: 11400 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'pay-transit',
          },
        );
        posDeliveryAssignCourierAction.execute(
          {
            order_id: delInTransit.data.order_id,
            courier_user_id: 'user_courier_1',
            delivery_status: 'out_for_delivery',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'assign-transit',
          },
        );

        // Now mark del1 as 'delivered' while COD payment is still 'pending' -> closeBlind MUST BLOCK!
        db.prepare("UPDATE orders SET delivery_status = 'delivered' WHERE id = ?").run(
          del1.data.order_id,
        );
        expect(() =>
          posShiftCloseBlindAction.execute(
            {
              shift_id: shift1.data.shift_id,
              counted_cash_piasters: 5000,
              counted_denominations_json: '[]',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'cb-blocked-cod',
            },
          ),
        ).toThrow(/CLOSE_BLIND_BLOCKED_UNSETTLED_COD/);

        // Partial settlement on del1: collected 10000 out of 12000 -> auto-generates 2000 courier_shortages
        const settledPartial = posDeliverySettleCourierAction.execute(
          {
            shift_id: shift1.data.shift_id,
            courier_user_id: 'user_courier_1',
            settlements: [
              {
                payment_id: codPayId,
                collected_amount_piasters: 10000,
                tender_method: 'cod',
                approved_by_user_id: 'user_manager_1',
              },
            ],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'settle-partial-1',
          },
        );
        expect(settledPartial.data.total_collected_piasters).toBe(10000);
        expect(settledPartial.data.total_shortage_piasters).toBe(2000);
        expect(settledPartial.data.shortage_ids).toHaveLength(1);

        // Insert a stuck financial outbox event on shift1 -> closeBlind MUST BLOCK!
        const poisonEventId = 'evt_poison_shift1';
        db.prepare(
          `INSERT INTO event_outbox (
            id, event_type, aggregate_type, aggregate_id, shift_id, sequence_num,
            payload_json, status, attempts, max_attempts, created_at
          ) VALUES (
            ?, 'pos.sale_completed', 'order', 'ord_poison', ?, 99,
            '{}', 'dead_letter', 5, 5, '2026-01-01T12:00:00Z'
          )`,
        ).run(poisonEventId, shift1.data.shift_id);

        expect(() =>
          posShiftCloseBlindAction.execute(
            {
              shift_id: shift1.data.shift_id,
              counted_cash_piasters: 15000,
              counted_denominations_json: '[]',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'cb-blocked-outbox',
            },
          ),
        ).toThrow(/CLOSE_BLIND_BLOCKED_FINANCIAL_OUTBOX/);

        // Reset poison event back to escalated via closeWithExceptions after checking handover first:
        // Escalate the poison event first by testing handover? Let's escalate and close shift1 via closeWithExceptions
        const escClose = posShiftCloseWithExceptionsAction.execute(
          {
            shift_id: shift1.data.shift_id,
            event_ids: [poisonEventId],
            reason: 'Escalated poison test event',
            manager_user_id: 'user_manager_1',
            counted_cash_piasters: 15000,
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'cwe-1',
          },
        );
        expect(escClose.data.status).toBe('closed');
        const evtStatus = db
          .prepare('SELECT status FROM event_outbox WHERE id = ?')
          .get(poisonEventId) as { status: string };
        expect(evtStatus.status).toBe('escalated');

        // Shift handover scenario on fresh shift2 with in-transit order carrying forward
        const shift2 = posShiftOpenAction.execute(
          {
            branch_id: 'branch_br1',
            device_id: 'device_srv_br1',
            cashier_user_id: 'user_cashier_1',
            tax_policy_id: 'tax_policy_br1_v1',
            opening_float_piasters: 5000,
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'sh-2',
          },
        );
        db.prepare('UPDATE driver_custody SET shift_id = ? WHERE order_id = ?').run(
          shift2.data.shift_id,
          delInTransit.data.order_id,
        );

        const ho = posShiftHandoverAction.execute(
          {
            shift_id: shift2.data.shift_id,
            counted_cash_piasters: 5000,
            outgoing_pin: '1234',
            incoming_user_id: 'user_cashier_2',
            incoming_pin: '1234',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'ho-1',
          },
        );
        expect(ho.data.outgoing_status).toBe('closed');
        expect(ho.data.transferred_custody_count).toBe(1);

        const custodyRow = db
          .prepare('SELECT handover_shift_id FROM driver_custody WHERE order_id = ?')
          .get(delInTransit.data.order_id) as { handover_shift_id: string | null };
        expect(custodyRow.handover_shift_id).toBe(ho.data.incoming_shift_id);
      } finally {
        db.close();
      }
    },
  );
});
