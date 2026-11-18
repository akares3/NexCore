import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPinOrPassword } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  posOrderAddItemsAction,
  posOrderApplyDiscountAction,
  posOrderCreateAction,
  posOrderPayAndCompleteAction,
  posShiftOpenAction,
} from '@nexcore/pos';

const tempDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p4-t03-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);

  const mgrHash = hashPinOrPassword('9988');
  const cshHash = hashPinOrPassword('1234');

  db.prepare(
    `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
     VALUES
       ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z'),
       ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', ?, 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
  ).run(mgrHash, cshHash);

  db.prepare(
    `INSERT INTO items (
      id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
      conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
      prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
    ) VALUES
      ('item_meal', 'MEAL-01', 'Standard Meal', 'cat_default', 'ready_item', 'piece', 'piece', 1, 3000000, 11400, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z'),
      ('item_feast', 'FST-01', 'Catering Platter', 'cat_default', 'ready_item', 'piece', 'piece', 1, 100000000, 570000, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z')`,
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

describe('P4-T03: Seeded order discount bps cap and cumulative shift discount cap', () => {
  it(
    'P4-T03: rejects cashier discount exceeding 5% (500 bps) without manager PIN, rejects shift total > 20000 piasters, and posts discounts_allowed when valid',
    { timeout: 25000 },
    () => {
      const db = createTestEnv();
      try {
        const shift = posShiftOpenAction.execute(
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
            idempotencyKey: 'sh-open',
          },
        );

        // Order 1: takeaway 10000 net (11400 inclusive)
        const ord1 = posOrderCreateAction.execute(
          { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'takeaway' },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'ord-1',
          },
        );
        posOrderAddItemsAction.execute(
          { order_id: ord1.data.order_id, items: [{ item_id: 'item_meal', quantity: 1 }] },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'add-1',
          },
        );

        // Cashier tries 6% (600 bps > 500 bps max_order_discount_bps) without manager PIN -> REJECTED
        expect(() =>
          posOrderApplyDiscountAction.execute(
            {
              order_id: ord1.data.order_id,
              discount_type: 'percent',
              value: 600,
              reason: 'VIP guest',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'disc-over-bps',
            },
          ),
        ).toThrow(/DISCOUNT_CAP_EXCEEDED/);

        // Cashier tries 6% with WRONG manager PIN -> REJECTED
        expect(() =>
          posOrderApplyDiscountAction.execute(
            {
              order_id: ord1.data.order_id,
              discount_type: 'percent',
              value: 600,
              reason: 'VIP guest',
              approved_by: 'user_manager_1',
              approver_pin: '0000',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'disc-wrong-pin',
            },
          ),
        ).toThrow(/INVALID_PIN/);

        // Cashier tries 5% (500 bps = exact limit -> 500 piasters off 10000 net -> 9500 net, VAT 1330, total 10830)
        const okDisc = posOrderApplyDiscountAction.execute(
          {
            order_id: ord1.data.order_id,
            discount_type: 'percent',
            value: 500,
            reason: 'Loyal guest 5%',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'disc-ok-500',
          },
        );
        expect(okDisc.data.discount_piasters).toBe(500);
        expect(okDisc.data.total_piasters).toBe(10830);

        const paid = posOrderPayAndCompleteAction.execute(
          {
            order_id: ord1.data.order_id,
            payments: [{ payment_method: 'cash', amount_piasters: 10830 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'pay-disc-1',
          },
        );

        const discLine = db
          .prepare(
            `SELECT jl.debit_piasters, jl.credit_piasters
             FROM journal_lines jl
             WHERE jl.journal_entry_id = ? AND jl.account_id = 'acc_5040'`,
          )
          .get(paid.data.journal_entry_id ?? '') as {
          debit_piasters: number;
          credit_piasters: number;
        };
        expect(discLine).toEqual({ debit_piasters: 500, credit_piasters: 0 });

        // Order 2: large platter (500,000 net). Cashier tries 4% (400 bps = 20000 piasters),
        // making cumulative shift discount 20500 > cashier_max_shift_discount_piasters (20000) -> REJECTED without manager PIN
        const ord2 = posOrderCreateAction.execute(
          { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'takeaway' },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'ord-2',
          },
        );
        posOrderAddItemsAction.execute(
          { order_id: ord2.data.order_id, items: [{ item_id: 'item_feast', quantity: 1 }] },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'add-2',
          },
        );

        expect(() =>
          posOrderApplyDiscountAction.execute(
            {
              order_id: ord2.data.order_id,
              discount_type: 'percent',
              value: 400,
              reason: 'Event discount',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'disc-shift-cap',
            },
          ),
        ).toThrow(/SHIFT_DISCOUNT_CAP_EXCEEDED/);

        // Approved with valid manager Argon2id PIN -> SUCCEEDS
        const approvedLarge = posOrderApplyDiscountAction.execute(
          {
            order_id: ord2.data.order_id,
            discount_type: 'percent',
            value: 600,
            reason: 'Approved VIP banquet',
            approved_by: 'user_manager_1',
            approver_pin: '9988',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'disc-mgr-ok',
          },
        );
        expect(approvedLarge.data.approved_by).toBe('user_manager_1');
        expect(approvedLarge.data.discount_piasters).toBe(30000);
      } finally {
        db.close();
      }
    },
  );
});
