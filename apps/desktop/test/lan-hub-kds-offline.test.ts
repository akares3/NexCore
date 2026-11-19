import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { coreDeviceRegisterAction } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { BranchLanHub, KdsOfflineClient } from '@nexcore/desktop';
import {
  kdsTicketRecallAction,
  posOrderAddItemsAction,
  posOrderCreateAction,
  posOrderFireItemsAction,
  posOrderRefirePrepAction,
  posShiftOpenAction,
} from '@nexcore/pos';

const tempDirs: string[] = [];

async function waitForCondition(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for async LAN hub delivery');
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p5-t02-'));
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
      'item_grill', 'GRL-01', 'Mixed Grill', 'cat_default', 'ready_item', 'piece', 'piece',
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

describe('P5-T02: LAN Hub device_token SHA-256 auth and offline KDS broadcast/catch-up without duplication', () => {
  it('P5-T02: rejects missing/wrong/inactive device tokens with 401 and delivers missed fire/refire/void ticket transitions on offline KDS reconnect', async () => {
    const db = createTestEnv();
    const kdsDevice = coreDeviceRegisterAction.execute(
      {
        id: 'dev_kds_kitchen_1',
        branch_id: 'branch_br1',
        code: 'KDS-KITCHEN-1',
        name: 'Kitchen Display 1',
        device_type: 'kds',
      },
      {
        db,
        actorType: 'user',
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
        idempotencyKey: 'reg-kds-1',
      },
    );

    const deactivatedDevice = coreDeviceRegisterAction.execute(
      {
        id: 'dev_kds_inactive',
        branch_id: 'branch_br1',
        code: 'KDS-OLD',
        name: 'Deactivated Display',
        device_type: 'kds',
      },
      {
        db,
        actorType: 'user',
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
        idempotencyKey: 'reg-kds-2',
      },
    );
    db.prepare('UPDATE devices SET is_active = 0 WHERE id = ?').run(deactivatedDevice.data.id);

    const hub = new BranchLanHub({
      db,
      branchId: 'branch_br1',
      host: '127.0.0.1',
      port: 0,
      pollIntervalMs: 50,
    });
    const bound = await hub.start();
    const baseUrl = `http://${bound.host}:${bound.port}`;
    const kdsClient = new KdsOfflineClient({
      baseUrl,
      deviceToken: kdsDevice.data.device_token,
      station: 'kitchen',
    });

    try {
      // 1. Security checks: missing, wrong, and inactive device tokens must return HTTP 401
      const noAuth = await fetch(`${baseUrl}/lan/health`);
      expect(noAuth.status).toBe(401);

      const badAuth = await fetch(`${baseUrl}/lan/kds/events?after_seq=0`, {
        headers: { Authorization: 'Bearer wrong_device_token_12345' },
      });
      expect(badAuth.status).toBe(401);

      const inactiveAuth = await fetch(`${baseUrl}/lan/kds/events?after_seq=0`, {
        headers: { Authorization: `Bearer ${deactivatedDevice.data.device_token}` },
      });
      expect(inactiveAuth.status).toBe(401);

      const validHealth = await fetch(`${baseUrl}/lan/health`, {
        headers: { Authorization: `Bearer ${kdsDevice.data.device_token}` },
      });
      expect(validHealth.status).toBe(200);

      // 2. Connect active KDS client via live authenticated SSE stream
      await kdsClient.connect();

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
          idempotencyKey: 'lan-sh-1',
        },
      );

      const ord = posOrderCreateAction.execute(
        { branch_id: 'branch_br1', shift_id: shift.data.shift_id, order_type: 'dine_in' },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'lan-ord-1',
        },
      );
      const added = posOrderAddItemsAction.execute(
        { order_id: ord.data.order_id, items: [{ item_id: 'item_grill', quantity: 1 }] },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'lan-add-1',
        },
      );
      const fired = posOrderFireItemsAction.execute(
        { order_id: ord.data.order_id, order_item_ids: added.data.added_order_item_ids },
        {
          db,
          actorType: 'user',
          actorId: 'user_cashier_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'lan-fire-1',
        },
      );
      hub.syncKdsStateFromDb();

      await waitForCondition(() => kdsClient.receivedEvents.length >= 1);
      expect(kdsClient.receivedEvents[0]?.event_type).toBe('kds.ticket.created');
      expect(kdsClient.receivedEvents[0]?.ticket_id).toBe(fired.data.ticket_ids[0]);
      const seqWhileOnline = kdsClient.getLastSeq();
      expect(seqWhileOnline).toBe(1);

      // 3. Disconnect KDS screen to simulate LAN outage
      kdsClient.disconnect();

      // While offline: refire prep (old -> superseded, round 2 -> new) AND cancel round 2 ticket (voided)
      const refired = posOrderRefirePrepAction.execute(
        {
          order_id: ord.data.order_id,
          reason: 'Ticket printer jammed offline',
          manager_user_id: 'user_manager_1',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'lan-refire-offline',
        },
      );
      hub.syncKdsStateFromDb();

      const round2TicketId = refired.data.new_ticket_ids[0] ?? '';
      kdsTicketRecallAction.execute(
        { ticket_id: round2TicketId, reason: 'Cancelled while KDS offline' },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'lan-recall-offline',
        },
      );
      hub.syncKdsStateFromDb();

      // 4. Reconnect KDS offline client -> MUST receive every missed event cleanly without duplication
      const caughtUp = await kdsClient.reconnect();
      expect(caughtUp.map((e) => e.event_type)).toEqual([
        'kds.ticket.superseded',
        'kds.ticket.created',
        'kds.ticket.voided',
      ]);
      expect(kdsClient.receivedEvents).toHaveLength(4);
      expect(kdsClient.receivedEvents.map((e) => e.seq)).toEqual([1, 2, 3, 4]);

      // Subsequent catch-up poll produces ZERO duplicates
      const duplicateCheck = await kdsClient.pollMissedEvents();
      expect(duplicateCheck).toHaveLength(0);
      expect(kdsClient.receivedEvents).toHaveLength(4);

      const devCursorRow = db
        .prepare('SELECT last_sequence_number FROM devices WHERE id = ?')
        .get(kdsDevice.data.id) as { last_sequence_number: number };
      expect(devCursorRow.last_sequence_number).toBe(4);
    } finally {
      kdsClient.disconnect();
      await hub.stop();
      db.close();
    }
  });
});
