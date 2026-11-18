import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { recalculateOrderTotals } from '@nexcore/pos';
import {
  posOrderAddItemsAction,
  posOrderCreateAction,
  posOrderMergeOrdersAction,
  posOrderPayAndCompleteAction,
  posOrderSplitCheckAction,
  posShiftOpenAction,
} from '@nexcore/pos';

const tempDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p4-t02-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);

  db.prepare(
    `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
     VALUES ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', 'pin_hash', 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
  ).run();

  db.prepare(
    `INSERT INTO items (
      id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
      conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
      prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
    ) VALUES (
      'item_steak', 'STK-01', 'Grilled Steak', 'cat_default', 'ready_item', 'piece', 'piece',
      1, 5000000, 11400, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z'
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

describe('P4-T02: Split check (split_parent), mergeOrders (merged), line tax snapshot, and mixed payment balance', () => {
  it('P4-T02: excludes split_parent and merged orders from revenue, freezes line tax snapshot across policy updates, and enforces exact mixed payment sum', () => {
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

      // 1. Dine-in order with 2 items of 11400 tax-inclusive -> net 20000, service 2400, VAT 3136, total 25536
      const parentOrd = posOrderCreateAction.execute(
        {
          branch_id: 'branch_br1',
          shift_id: shift.data.shift_id,
          order_type: 'dine_in',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ord-parent',
        },
      );

      const added = posOrderAddItemsAction.execute(
        {
          order_id: parentOrd.data.order_id,
          items: [
            { item_id: 'item_steak', quantity: 1 },
            { item_id: 'item_steak', quantity: 1 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'add-parent',
        },
      );
      expect(added.data.total_piasters).toBe(25536);

      // 2. Insert newer branch_tax_policies v2 AFTER items were snapshotted
      db.prepare(
        `INSERT INTO branch_tax_policies (
          id, branch_id, policy_version, tax_rate_bps, service_charge_bps,
          service_charge_scope, service_base_config, price_includes_tax,
          cash_rounding_step_piasters, effective_from, created_by, created_at
        ) VALUES (
          'tax_policy_br1_v2', 'branch_br1', 2, 2000, 1500,
          'dine_in', 'net_after_discount', 1, 5, '2026-06-01T00:00:00Z', 'user_owner_default', '2026-06-01T00:00:00Z'
        )`,
      ).run();

      // Recomputing existing order strictly uses line snapshot (1400/1200 -> still 25536)
      const recalced = recalculateOrderTotals(db, parentOrd.data.order_id);
      expect(recalced.total_piasters).toBe(25536);

      // 3. Split check equally into 2 children (each 12768)
      const splitRes = posOrderSplitCheckAction.execute(
        {
          order_id: parentOrd.data.order_id,
          split_kind: 'equal',
          allocations: [
            { order_item_ids: [added.data.added_order_item_ids[0] ?? ''] },
            { order_item_ids: [added.data.added_order_item_ids[1] ?? ''] },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'split-1',
        },
      );

      expect(splitRes.data.parent_status).toBe('split_parent');
      expect(splitRes.data.child_orders).toHaveLength(2);
      expect(splitRes.data.child_orders[0]?.total_piasters).toBe(12768);
      expect(splitRes.data.child_orders[1]?.total_piasters).toBe(12768);

      const child1Id = splitRes.data.child_orders[0]?.order_id ?? '';
      const child2Id = splitRes.data.child_orders[1]?.order_id ?? '';

      // 4. Reject mixed payments off by 1 piaster (12767 != 12768)
      expect(() =>
        posOrderPayAndCompleteAction.execute(
          {
            order_id: child1Id,
            payments: [
              { payment_method: 'card', amount_piasters: 5000 },
              { payment_method: 'wallet', amount_piasters: 5000 },
              { payment_method: 'cash', amount_piasters: 2767 },
            ],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'pay-bad-sum',
          },
        ),
      ).toThrow(/PAYMENT_TOTAL_MISMATCH/);

      // 5. Pay both children with exact mixed/single payments
      const pay1 = posOrderPayAndCompleteAction.execute(
        {
          order_id: child1Id,
          payments: [
            { payment_method: 'card', amount_piasters: 5000 },
            { payment_method: 'wallet', amount_piasters: 5000 },
            { payment_method: 'cash', amount_piasters: 2768 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'pay-child-1',
        },
      );
      expect(pay1.data.status).toBe('completed');
      expect(pay1.data.payment_ids).toHaveLength(3);

      posOrderPayAndCompleteAction.execute(
        {
          order_id: child2Id,
          payments: [{ payment_method: 'instapay', amount_piasters: 12768 }],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'pay-child-2',
        },
      );

      // Verify split_parent is NOT double-counted in shift revenue
      const revenueRow = db
        .prepare(
          `SELECT COALESCE(SUM(total_piasters), 0) AS rev
           FROM orders
           WHERE shift_id = ? AND status NOT IN ('split_parent', 'merged', 'voided_before_prep', 'voided_after_prep')`,
        )
        .get(shift.data.shift_id) as { rev: number };
      expect(revenueRow.rev).toBe(25536);

      // 6. Merge two separate takeaway orders -> source orders marked 'merged'
      const m1 = posOrderCreateAction.execute(
        { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'takeaway' },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'm-ord-1',
        },
      );
      const m2 = posOrderCreateAction.execute(
        { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'takeaway' },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'm-ord-2',
        },
      );
      posOrderAddItemsAction.execute(
        { order_id: m1.data.order_id, items: [{ item_id: 'item_steak', quantity: 1 }] },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'm-add-1',
        },
      );
      posOrderAddItemsAction.execute(
        { order_id: m2.data.order_id, items: [{ item_id: 'item_steak', quantity: 1 }] },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'm-add-2',
        },
      );

      const merged = posOrderMergeOrdersAction.execute(
        { order_ids: [m1.data.order_id, m2.data.order_id] },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'merge-run-1',
        },
      );
      expect(merged.data.total_piasters).toBe(22800);

      const srcStatuses = db
        .prepare('SELECT status, merged_into_order_id FROM orders WHERE id IN (?, ?)')
        .all(m1.data.order_id, m2.data.order_id) as Array<{
        status: string;
        merged_into_order_id: string | null;
      }>;
      expect(srcStatuses.every((s) => s.status === 'merged')).toBe(true);
      expect(srcStatuses.every((s) => s.merged_into_order_id === merged.data.target_order_id)).toBe(
        true,
      );
    } finally {
      db.close();
    }
  });
});
