import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { inventoryStockOpeningAction } from '@nexcore/inventory';
import {
  posOrderAddItemsAction,
  posOrderCreateAction,
  posOrderFireItemsAction,
  posOrderPayAndCompleteAction,
  posOrderRefundAction,
  posOrderVoidItemAction,
  posOrderVoidOrderAction,
  posShiftOpenAction,
} from '@nexcore/pos';

const tempDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p4-t04-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);

  db.prepare(
    `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
     VALUES
       ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', 'pin_mgr', 'role_manager', 1, '2026-01-01T00:00:00Z'),
       ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', 'pin_csh', 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
  ).run();

  db.prepare(
    `INSERT INTO items (
      id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
      conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
      prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
    ) VALUES (
      'item_cake', 'CAK-01', 'Honey Cake Slice', 'cat_default', 'ready_item', 'piece', 'piece',
      1, 2000000, 5700, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z'
    )`,
  ).run();

  inventoryStockOpeningAction.execute(
    {
      warehouse_id: 'wh_br1_main',
      item_id: 'item_cake',
      qty_base_units: 10,
      unit_cost_milli_piasters: 2000000,
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_manager_1',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'open-cake-10',
    },
  );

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

describe('P4-T04: Automatic void_stage derivation, restock vs waste refund, and trg_refund_same_payment_method', () => {
  it('P4-T04: forbids manual void_stage, derives before_prep/after_prep automatically, enforces same payment_method trigger on refund, and handles restock=1 vs restock=0', () => {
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

      // 1. Reject manual void_stage
      expect(() =>
        posOrderVoidOrderAction.execute(
          {
            order_id: 'ord_any',
            reason: 'manual attempt',
            void_stage: 'before_prep',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'manual-vs-1',
          },
        ),
      ).toThrow(/MANUAL_VOID_STAGE_FORBIDDEN/);

      // 2. Unfired order void derives void_stage = 'before_prep' (allowed for cashier without manager)
      const ordBefore = posOrderCreateAction.execute(
        { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'takeaway' },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ord-before',
        },
      );
      posOrderAddItemsAction.execute(
        { order_id: ordBefore.data.order_id, items: [{ item_id: 'item_cake', quantity: 1 }] },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'add-before',
        },
      );
      const voidBefore = posOrderVoidOrderAction.execute(
        { order_id: ordBefore.data.order_id, reason: 'Changed mind before prep' },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'void-before',
        },
      );
      expect(voidBefore.data.void_stage).toBe('before_prep');
      expect(voidBefore.data.order_status).toBe('voided_before_prep');

      // 3. Fired item void derives 'after_prep' -> rejected without manager, accepted with manager
      const ordAfter = posOrderCreateAction.execute(
        { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'takeaway' },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ord-after',
        },
      );
      const addedAfter = posOrderAddItemsAction.execute(
        {
          order_id: ordAfter.data.order_id,
          items: [
            { item_id: 'item_cake', quantity: 1 },
            { item_id: 'item_cake', quantity: 1 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'add-after',
        },
      );
      posOrderFireItemsAction.execute(
        {
          order_id: ordAfter.data.order_id,
          order_item_ids: addedAfter.data.added_order_item_ids,
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'fire-after',
        },
      );

      const firstItemId = addedAfter.data.added_order_item_ids[0] ?? '';
      expect(() =>
        posOrderVoidItemAction.execute(
          {
            order_id: ordAfter.data.order_id,
            order_item_id: firstItemId,
            reason: 'Dropped slice',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'void-after-no-mgr',
          },
        ),
      ).toThrow(/MANAGER_APPROVAL_REQUIRED/);

      const voidItemOk = posOrderVoidItemAction.execute(
        {
          order_id: ordAfter.data.order_id,
          order_item_id: firstItemId,
          reason: 'Dropped slice',
          approved_by_user_id: 'user_manager_1',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'void-after-ok',
        },
      );
      expect(voidItemOk.data.void_stage).toBe('after_prep');
      expect(voidItemOk.data.total_piasters).toBe(5700);

      // 4. Pay remaining slice with CARD -> test trg_refund_same_payment_method ABORT if cash attempted
      const paidCard = posOrderPayAndCompleteAction.execute(
        {
          order_id: ordAfter.data.order_id,
          payments: [{ payment_method: 'card', amount_piasters: 5700 }],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'pay-card-1',
        },
      );
      const cardPaymentId = paidCard.data.payment_ids[0] ?? '';

      expect(() =>
        posOrderRefundAction.execute(
          {
            order_id: ordAfter.data.order_id,
            amount_piasters: 5700,
            allocations: [
              { payment_id: cardPaymentId, amount_piasters: 5700, payment_method: 'cash' },
            ],
            restock: 1,
            reason: 'Wrong refund channel',
            approved_by_user_id: 'user_manager_1',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'ref-wrong-method',
          },
        ),
      ).toThrow(/refund payment_method must match original payment_method/);

      // Stock went 10 -> 9 after 1 remaining slice paid; refunding with restock=1 restores to 10
      const stockBeforeRestock = db
        .prepare("SELECT SUM(quantity_delta_base_units) AS qty FROM stock_movements WHERE item_id = 'item_cake'")
        .get() as { qty: number };
      expect(stockBeforeRestock.qty).toBe(9);

      const refRestock1 = posOrderRefundAction.execute(
        {
          order_id: ordAfter.data.order_id,
          amount_piasters: 5700,
          restock: 1,
          reason: 'Returned sealed box',
          approved_by_user_id: 'user_manager_1',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ref-restock-1',
        },
      );
      expect(refRestock1.data.restock).toBe(1);

      const stockAfterRestock = db
        .prepare("SELECT SUM(quantity_delta_base_units) AS qty FROM stock_movements WHERE item_id = 'item_cake'")
        .get() as { qty: number };
      expect(stockAfterRestock.qty).toBe(10);

      const restockCogsLine = db
        .prepare(
          `SELECT account_id, debit_piasters, credit_piasters
           FROM journal_lines
           WHERE journal_entry_id = ? AND debit_piasters > 0`,
        )
        .get(refRestock1.data.cogs_journal_entry_id ?? '') as {
        account_id: string;
        debit_piasters: number;
      };
      expect(restockCogsLine.account_id).toBe('acc_1210'); // inventory_asset

      // 5. Refund with restock = 0 keeps stock deducted and debits waste_expense (acc_5020)
      const ordWaste = posOrderCreateAction.execute(
        { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'takeaway' },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ord-waste',
        },
      );
      posOrderAddItemsAction.execute(
        { order_id: ordWaste.data.order_id, items: [{ item_id: 'item_cake', quantity: 1 }] },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'add-waste',
        },
      );
      posOrderPayAndCompleteAction.execute(
        {
          order_id: ordWaste.data.order_id,
          payments: [{ payment_method: 'cash', amount_piasters: 5700 }],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'pay-waste',
        },
      );

      const refRestock0 = posOrderRefundAction.execute(
        {
          order_id: ordWaste.data.order_id,
          amount_piasters: 5700,
          restock: 0,
          reason: 'Opened spoiled food',
          approved_by_user_id: 'user_manager_1',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ref-restock-0',
        },
      );
      expect(refRestock0.data.restock).toBe(0);

      const stockAfterWasteRefund = db
        .prepare("SELECT SUM(quantity_delta_base_units) AS qty FROM stock_movements WHERE item_id = 'item_cake'")
        .get() as { qty: number };
      expect(stockAfterWasteRefund.qty).toBe(9);

      const wasteLine = db
        .prepare(
          `SELECT account_id, debit_piasters
           FROM journal_lines
           WHERE journal_entry_id = ? AND debit_piasters > 0`,
        )
        .get(refRestock0.data.cogs_journal_entry_id ?? '') as {
        account_id: string;
        debit_piasters: number;
      };
      expect(wasteLine.account_id).toBe('acc_5020'); // waste_expense
    } finally {
      db.close();
    }
  });
});
