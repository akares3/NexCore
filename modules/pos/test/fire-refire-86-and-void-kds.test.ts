import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  kdsTicketListAction,
  kdsTicketRecallAction,
  kdsTicketUpdateItemStatusAction,
  posItemOpenOrdersImpactAction,
  posItemSet86Action,
  posOrderAddItemsAction,
  posOrderCreateAction,
  posOrderFireItemsAction,
  posOrderRefirePrepAction,
  posShiftOpenAction,
} from '@nexcore/pos';

const tempDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p4-t01-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);

  db.prepare(
    `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
     VALUES
       ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', 'pin_hash_mgr', 'role_manager', 1, '2026-01-01T00:00:00Z'),
       ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', 'pin_hash_csh', 'role_cashier', 1, '2026-01-01T00:00:00Z'),
       ('user_barista_1', 'org_default', 'branch_br1', 'Barista One', 'pin_hash_bar', 'role_barista', 1, '2026-01-01T00:00:00Z')`,
  ).run();

  db.prepare(
    `INSERT INTO items (
      id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
      conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
      prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
    ) VALUES
      ('item_espresso', 'ESP-01', 'Double Espresso', 'cat_default', 'ready_item', 'piece', 'piece', 1, 1500000, 5700, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z'),
      ('item_burger', 'BRG-01', 'Smash Burger', 'cat_default', 'ready_item', 'piece', 'piece', 1, 4000000, 11400, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z')`,
  ).run();

  db.prepare(
    `INSERT INTO dining_tables (id, branch_id, table_code, section_name, capacity, status)
     VALUES ('tbl_1', 'branch_br1', 'T1', 'Main Hall', 4, 'available')`,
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

describe('P4-T01: Order firing, KDS refire (superseded), manual 86 trigger, negative qty rejection & recall/void', () => {
  it('P4-T01: fires to KDS, refires superseding prior ticket, enforces manual_86 manager trigger, rejects negative qty, and voids recalled ticket', () => {
    const db = createTestEnv();
    try {
      const shiftRes = posShiftOpenAction.execute(
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_cashier_1',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 10000,
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'sh-open-1',
        },
      );

      const orderRes = posOrderCreateAction.execute(
        {
          branch_id: 'branch_br1',
          shift_id: shiftRes.data.shift_id,
          order_type: 'dine_in',
          table_id: 'tbl_1',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ord-create-1',
        },
      );

      // Negative quantity must be rejected
      expect(() =>
        posOrderAddItemsAction.execute(
          {
            order_id: orderRes.data.order_id,
            items: [{ item_id: 'item_espresso', quantity: -2 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'neg-qty-1',
          },
        ),
      ).toThrow(/NEGATIVE_OR_ZERO_QUANTITY_FORBIDDEN/);

      const addRes = posOrderAddItemsAction.execute(
        {
          order_id: orderRes.data.order_id,
          items: [
            { item_id: 'item_espresso', quantity: 1 },
            { item_id: 'item_burger', quantity: 1 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'add-items-1',
        },
      );
      expect(addRes.data.added_order_item_ids).toHaveLength(2);

      // Open orders impact sees open order before payment
      const impactRes = posItemOpenOrdersImpactAction.execute(
        { branch_id: 'branch_br1', item_id: 'item_burger' },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1' },
      );
      expect(impactRes.data.impacted_count).toBe(1);

      // Fire to KDS creates bar + kitchen tickets
      const fireRes = posOrderFireItemsAction.execute(
        {
          order_id: orderRes.data.order_id,
          order_item_ids: addRes.data.added_order_item_ids,
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'fire-1',
        },
      );
      expect(fireRes.data.ticket_ids).toHaveLength(2);
      expect(fireRes.data.round_number).toBe(1);

      // Barista updates bar ticket item -> preparing
      const listed = kdsTicketListAction.execute(
        { branch_id: 'branch_br1', station: 'bar' },
        { db, actorType: 'user', actorId: 'user_barista_1', deviceId: 'device_srv_br1' },
      );
      const barTicketItemId = listed.data.tickets[0]?.items[0]?.ticket_item_id;
      expect(barTicketItemId).toBeTruthy();

      const updRes = kdsTicketUpdateItemStatusAction.execute(
        { ticket_item_id: barTicketItemId ?? '', status: 'firing' },
        {
          db,
          actorType: 'user',
          actorId: 'user_barista_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'kds-upd-1',
        },
      );
      expect(updRes.data.ticket_status).toBe('preparing');

      // Refire prep marks prior tickets 'superseded' and creates round 2
      const refireRes = posOrderRefirePrepAction.execute(
        {
          order_id: orderRes.data.order_id,
          reason: 'Ticket misplaced on pass',
          manager_user_id: 'user_manager_1',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'refire-1',
        },
      );
      expect(refireRes.data.round_number).toBe(2);
      expect(refireRes.data.superseded_ticket_ids).toEqual(fireRes.data.ticket_ids);
      expect(refireRes.data.new_ticket_ids).toHaveLength(2);
      expect(refireRes.data.source_print_job_id).toBe(fireRes.data.print_job_id);

      const oldTicketStatuses = db
        .prepare('SELECT status FROM kds_tickets WHERE id IN (?, ?)')
        .all(...fireRes.data.ticket_ids) as Array<{ status: string }>;
      expect(oldTicketStatuses.every((r) => r.status === 'superseded')).toBe(true);

      // Recall / cancel a new KDS ticket transitions it to 'voided'
      const newTicketId = refireRes.data.new_ticket_ids[0] ?? '';
      const recallRes = kdsTicketRecallAction.execute(
        { ticket_id: newTicketId, reason: 'Guest changed drink' },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'recall-1',
        },
      );
      expect(recallRes.data.status).toBe('voided');
      const recalledDbRow = db
        .prepare('SELECT status FROM kds_tickets WHERE id = ?')
        .get(newTicketId) as { status: string };
      expect(recalledDbRow.status).toBe('voided');

      // Manual 86 without approved_by_user_id FAILS via SQLite trigger
      expect(() =>
        posItemSet86Action.execute(
          {
            item_id: 'item_espresso',
            branch_id: 'branch_br1',
            is_available: 0,
            reason: 'manual_86',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'set86-no-mgr',
          },
        ),
      ).toThrow(/manual_86 requires manager or owner approval/);

      // Manual 86 WITH manager approval SUCCEEDS and blocks adding the item
      const set86Ok = posItemSet86Action.execute(
        {
          item_id: 'item_espresso',
          branch_id: 'branch_br1',
          is_available: 0,
          reason: 'manual_86',
          approved_by_user_id: 'user_manager_1',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'set86-ok',
        },
      );
      expect(set86Ok.data.is_available).toBe(0);

      expect(() =>
        posOrderAddItemsAction.execute(
          {
            order_id: orderRes.data.order_id,
            items: [{ item_id: 'item_espresso', quantity: 1 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'add-after-86',
          },
        ),
      ).toThrow(/ITEM_OUT_OF_STOCK_86/);
    } finally {
      db.close();
    }
  });
});
