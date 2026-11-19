import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import '@nexcore/accounting';
import '@nexcore/pos';
import { executeRegisteredAction } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  CloudSyncEngine,
  InMemoryCloudSyncTransport,
  SupabaseHttpCloudSyncTransport,
  captureBranchOperationsToSyncOutbox,
  computeCloudOwnerBranchSummary,
  computeLocalOwnerBranchSummary,
  enqueueSyncOutboxRecord,
  verifyOwnerDashboardParity,
} from '@nexcore/sync-engine';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function runUserAction<TData>(
  db: DatabaseSync,
  actionName: string,
  payload: Record<string, unknown>,
  options: {
    actorId: string;
    idempotencyKey: string;
    overrideByUserId?: string;
  },
): TData {
  const res = executeRegisteredAction(actionName, payload, {
    db,
    actorType: 'user',
    actorId: options.actorId,
    deviceId: 'device_srv_br1',
    idempotencyKey: options.idempotencyKey,
    overrideByUserId: options.overrideByUserId,
  });
  return res.data as TData;
}

describe('P6-T01: Idempotent cloud sync_outbox delivery & exact-piaster Owner Mobile PWA parity', () => {
  it('P6-T01: syncs pending/failed rows after outage & dropped-ACK without duplicates and matches Owner Dashboard to exact piaster', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p6-t01-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'cloud-sync.sqlite');
    const db = openDatabase({ dbPath });

    try {
      applySchemaAndSeeds(db);
      db.prepare(
        `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
         VALUES
           ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', 'pin_mgr', 'role_manager', 1, '2026-01-01T00:00:00Z'),
           ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', 'pin_csh', 'role_cashier', 1, '2026-01-01T00:00:00Z'),
           ('user_courier_1', 'org_default', 'branch_br1', 'Courier One', 'pin_cou', 'role_courier', 1, '2026-01-01T00:00:00Z')`,
      ).run();

      db.prepare(
        `INSERT INTO items (
          id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
          conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
          prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
        ) VALUES
          ('item_latte', 'LAT-01', 'Caffe Latte', 'cat_default', 'ready_item', 'piece', 'piece', 1, 1500000, 11400, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z'),
          ('item_wrap', 'WRP-01', 'Chicken Wrap', 'cat_default', 'ready_item', 'piece', 'piece', 1, 2000000, 5700, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z')`,
      ).run();

      // 1. Setup accounting opening balance & drawer float, then open shift
      runUserAction(
        db,
        'accounting.openingBalance.set',
        {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 100000,
          as_of_date: '2026-04-10',
        },
        { actorId: 'user_owner_default', idempotencyKey: 'p6-ob-safe' },
      );

      runUserAction(
        db,
        'accounting.safe.transfer',
        {
          branch_id: 'branch_br1',
          from_account_role: 'main_safe',
          to_account_role: 'cash_drawer',
          amount_piasters: 20000,
        },
        { actorId: 'user_owner_default', idempotencyKey: 'p6-float-xfer' },
      );

      runUserAction(
        db,
        'accounting.expenseCategory.create',
        {
          id: 'expcat_p6',
          name: 'Shift Petty Cash',
          account_id: 'acc_6010',
        },
        { actorId: 'user_owner_default', idempotencyKey: 'p6-expcat' },
      );

      const shift = runUserAction<{ shift_id: string }>(
        db,
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_cashier_1',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 20000,
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-sh-open' },
      );
      const shiftId = shift.shift_id;

      // Sale 1: Cash Dine-in (10000 net + 1200 service + 1568 VAT = 12768 -> cash rounding step 5 = 12770 + 500 tip = 13270)
      const ordCash = runUserAction<{ order_id: string }>(
        db,
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shiftId, order_type: 'dine_in' },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-ord-cash' },
      );
      runUserAction(
        db,
        'pos.order.addItems',
        { order_id: ordCash.order_id, items: [{ item_id: 'item_latte', quantity: 1 }] },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-add-cash' },
      );
      runUserAction(
        db,
        'pos.order.payAndComplete',
        {
          order_id: ordCash.order_id,
          payments: [{ payment_method: 'cash', amount_piasters: 13270 }],
          tip_piasters: 500,
          apply_cash_rounding: true,
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-pay-cash' },
      );

      // Sale 2: Card Takeaway (5700)
      const ordCard = runUserAction<{ order_id: string }>(
        db,
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shiftId, order_type: 'takeaway' },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-ord-card' },
      );
      runUserAction(
        db,
        'pos.order.addItems',
        { order_id: ordCard.order_id, items: [{ item_id: 'item_wrap', quantity: 1 }] },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-add-card' },
      );
      runUserAction(
        db,
        'pos.order.payAndComplete',
        { order_id: ordCard.order_id, payments: [{ payment_method: 'card', amount_piasters: 5700 }] },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-pay-card' },
      );

      // Sale 3: Wallet Takeaway (5700 -> will be refunded later during offline phase)
      const ordWallet = runUserAction<{ order_id: string }>(
        db,
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shiftId, order_type: 'takeaway' },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-ord-wallet' },
      );
      runUserAction(
        db,
        'pos.order.addItems',
        { order_id: ordWallet.order_id, items: [{ item_id: 'item_wrap', quantity: 1 }] },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-add-wallet' },
      );
      runUserAction(
        db,
        'pos.order.payAndComplete',
        {
          order_id: ordWallet.order_id,
          payments: [{ payment_method: 'wallet', amount_piasters: 5700 }],
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-pay-wallet' },
      );

      // Sale 4: InstaPay Takeaway (5700)
      const ordInsta = runUserAction<{ order_id: string }>(
        db,
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shiftId, order_type: 'takeaway' },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-ord-insta' },
      );
      runUserAction(
        db,
        'pos.order.addItems',
        { order_id: ordInsta.order_id, items: [{ item_id: 'item_wrap', quantity: 1 }] },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-add-insta' },
      );
      runUserAction(
        db,
        'pos.order.payAndComplete',
        {
          order_id: ordInsta.order_id,
          payments: [{ payment_method: 'instapay', amount_piasters: 5700 }],
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-pay-insta' },
      );

      const transport = new InMemoryCloudSyncTransport(() => '2026-04-10T18:00:00Z');
      const engine = new CloudSyncEngine({
        db,
        transport,
        batchSize: 500,
        nowIso: () => '2026-04-10T18:00:00Z',
      });

      // 2. First sync batch while online
      const cap1 = captureBranchOperationsToSyncOutbox(db, {
        branchId: 'branch_br1',
        deviceId: 'device_srv_br1',
      });
      expect(cap1.enqueued).toBeGreaterThan(0);

      const sync1 = await engine.syncOnce();
      expect(sync1.scanned).toBe(cap1.enqueued);
      expect(sync1.synced).toBe(cap1.enqueued);
      expect(sync1.applied).toBe(cap1.enqueued);
      expect(sync1.failed).toBe(0);
      expect(transport.getRecordCount()).toBe(cap1.enqueued);

      const countsAfterSync1 = engine.getOutboxCounts();
      expect(countsAfterSync1.pending).toBe(0);
      expect(countsAfterSync1.failed).toBe(0);
      expect(countsAfterSync1.synced).toBe(cap1.enqueued);

      // 3. Simulate full internet outage: branch keeps running COD sale, deposit, tip payout, expense, refund, Z-report & closeBlind offline
      transport.setOffline(true);

      const ordCod = runUserAction<{ order_id: string }>(
        db,
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shiftId, order_type: 'delivery' },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-ord-cod' },
      );
      runUserAction(
        db,
        'pos.order.addItems',
        { order_id: ordCod.order_id, items: [{ item_id: 'item_latte', quantity: 1 }] },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-add-cod' },
      );
      const codPaid = runUserAction<{ payment_ids: string[] }>(
        db,
        'pos.order.payAndComplete',
        { order_id: ordCod.order_id, payments: [{ payment_method: 'cod', amount_piasters: 11400 }] },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-pay-cod' },
      );
      runUserAction(
        db,
        'pos.delivery.assignCourier',
        {
          order_id: ordCod.order_id,
          courier_user_id: 'user_courier_1',
          delivery_status: 'delivered',
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-assign-cod' },
      );

      runUserAction(
        db,
        'pos.shift.deposit',
        { shift_id: shiftId, to_account_role: 'main_safe', amount_piasters: 5000 },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-deposit' },
      );

      runUserAction(
        db,
        'pos.shift.tipPayout',
        {
          shift_id: shiftId,
          paid_from_account_role: 'cash_drawer',
          payment_method: 'cash',
          amount_piasters: 500,
          approved_by_user_id: 'user_manager_1',
        },
        { actorId: 'user_manager_1', idempotencyKey: 'p6-tipout' },
      );

      runUserAction(
        db,
        'accounting.expense.record',
        {
          branch_id: 'branch_br1',
          shift_id: shiftId,
          category_id: 'expcat_p6',
          amount_piasters: 1000,
          paid_from_account_role: 'cash_drawer',
        },
        {
          actorId: 'user_cashier_1',
          overrideByUserId: 'user_manager_1',
          idempotencyKey: 'p6-expense',
        },
      );

      runUserAction(
        db,
        'pos.order.refund',
        {
          order_id: ordWallet.order_id,
          amount_piasters: 5700,
          restock: 1,
          reason: 'Customer cancelled order',
          approved_by_user_id: 'user_manager_1',
        },
        { actorId: 'user_manager_1', idempotencyKey: 'p6-refund-wallet' },
      );

      const codPaymentId = codPaid.payment_ids[0];
      expect(codPaymentId).toBeTruthy();
      runUserAction(
        db,
        'pos.delivery.settleCourier',
        {
          shift_id: shiftId,
          courier_user_id: 'user_courier_1',
          settlements: [
            {
              payment_id: codPaymentId,
              collected_amount_piasters: 11400,
              tender_method: 'cod',
            },
          ],
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-settle-cod' },
      );

      // Expected cash = 20000 + 12770 + 500 + 11400 - 5000 - 500 - 1000 = 38170
      const expectedCashExact = 38170;

      runUserAction(
        db,
        'pos.zreport.record',
        {
          shift_id: shiftId,
          device_id: 'device_srv_br1',
          report_date: '2026-04-10',
          total_card_piasters: 5700,
          total_wallet_piasters: 0,
          total_instapay_piasters: 5700,
          reference: 'Z-P6-01',
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-zrep' },
      );

      runUserAction(
        db,
        'pos.shift.closeBlind',
        {
          shift_id: shiftId,
          counted_cash_piasters: expectedCashExact,
          counted_denominations_json: JSON.stringify([
            { denomination_piasters: 10000, count: 3 },
            { denomination_piasters: 8170, count: 1 },
          ]),
        },
        { actorId: 'user_cashier_1', idempotencyKey: 'p6-close-blind' },
      );

      const cap2 = captureBranchOperationsToSyncOutbox(db, {
        branchId: 'branch_br1',
        deviceId: 'device_srv_br1',
      });
      expect(cap2.enqueued).toBeGreaterThan(2);

      // 4. Outage sync attempt: pending rows transition to 'failed' with clear error (never deleted), synced rows untouched
      const pushCallsBeforeOutage = transport.totalPushCalls;
      const syncOutage = await engine.syncOnce();
      expect(syncOutage.skipped_already_synced).toBe(cap1.enqueued);
      expect(syncOutage.scanned).toBe(cap2.enqueued);
      expect(syncOutage.synced).toBe(0);
      expect(syncOutage.failed).toBe(cap2.enqueued);
      expect(transport.totalPushCalls - pushCallsBeforeOutage).toBe(cap2.enqueued);
      expect(transport.getRecordCount()).toBe(cap1.enqueued);

      const failedDuringOutage = engine.listOutboxRows('failed');
      expect(failedDuringOutage.length).toBe(cap2.enqueued);
      for (const row of failedDuringOutage) {
        expect(row.error).toContain('CLOUD_TRANSPORT_OFFLINE');
      }

      // 5. Reconnect with injected partial transient error AND crash-after-cloud-commit (dropped ACK)
      transport.setOffline(false);
      const transientKey = failedDuringOutage[0]?.idempotency_key;
      const droppedAckKey = failedDuringOutage[1]?.idempotency_key;
      expect(transientKey).toBeDefined();
      expect(droppedAckKey).toBeDefined();
      if (!transientKey || !droppedAckKey) {
        throw new Error('Expected at least 2 failed outbox rows to test recovery');
      }

      transport.failOnceForKey(transientKey, 'TRANSIENT_503_GATEWAY_TIMEOUT');
      transport.dropAckAfterPersistOnce(droppedAckKey);

      const syncPartial = await engine.syncOnce();
      expect(syncPartial.skipped_already_synced).toBe(cap1.enqueued);
      expect(syncPartial.scanned).toBe(cap2.enqueued);
      expect(syncPartial.synced).toBe(cap2.enqueued - 2);
      expect(syncPartial.failed).toBe(2);
      // droppedAckKey WAS persisted to cloud before its ACK was lost!
      expect(transport.hasIdempotencyKey(droppedAckKey)).toBe(true);
      expect(transport.hasIdempotencyKey(transientKey)).toBe(false);

      // 6. Final recovery sync: transientKey applies cleanly; droppedAckKey hits duplicate_noop (0 duplicates!)
      const syncRecover = await engine.syncOnce();
      expect(syncRecover.scanned).toBe(2);
      expect(syncRecover.synced).toBe(2);
      expect(syncRecover.applied).toBe(1);
      expect(syncRecover.duplicate_noops).toBe(1);
      expect(syncRecover.failed).toBe(0);

      const totalOutboxCount = engine.getOutboxCounts();
      expect(totalOutboxCount.pending).toBe(0);
      expect(totalOutboxCount.failed).toBe(0);
      expect(totalOutboxCount.synced).toBe(cap1.enqueued + cap2.enqueued);
      expect(transport.getRecordCount()).toBe(totalOutboxCount.total);

      // 7. Re-capture & re-sync idempotency proofs: zero new outbox rows, zero pushes of synced rows, zero cloud duplicates on replay
      const cap3 = captureBranchOperationsToSyncOutbox(db, {
        branchId: 'branch_br1',
        deviceId: 'device_srv_br1',
      });
      expect(cap3.enqueued).toBe(0);

      const pushCallsBeforeIdleSync = transport.totalPushCalls;
      const syncIdle = await engine.syncOnce();
      expect(syncIdle.scanned).toBe(0);
      expect(syncIdle.skipped_already_synced).toBe(totalOutboxCount.total);
      expect(transport.totalPushCalls).toBe(pushCallsBeforeIdleSync);

      const sampleSynced = engine.listOutboxRows('synced')[0];
      expect(sampleSynced).toBeDefined();
      if (!sampleSynced) {
        throw new Error('Expected synced row');
      }
      const replayResult = await transport.pushRecord({
        outbox_id: sampleSynced.id,
        device_id: sampleSynced.device_id,
        action_name: sampleSynced.action_name,
        idempotency_key: sampleSynced.idempotency_key,
        payload_json: sampleSynced.payload_json,
        created_at: sampleSynced.created_at,
      });
      expect(replayResult.outcome).toBe('duplicate_noop');
      expect(transport.getRecordCount()).toBe(totalOutboxCount.total);

      // 8. Owner Dashboard exact-piaster parity check (local SQLite vs deduplicated cloud records)
      const localSummary = computeLocalOwnerBranchSummary(db, 'branch_br1');
      const cloudSummary = computeCloudOwnerBranchSummary(transport.getRecords(), 'branch_br1');
      const parity = verifyOwnerDashboardParity(localSummary, cloudSummary);

      expect(parity.ok).toBe(true);
      expect(parity.mismatches).toEqual([]);

      expect(cloudSummary.completed_orders_count).toBe(4);
      expect(cloudSummary.refunded_orders_count).toBe(1);
      expect(cloudSummary.closed_shifts_count).toBe(1);
      expect(cloudSummary.drawer_expenses_piasters).toBe(1000);
      expect(cloudSummary.expected_cash_total_piasters).toBe(expectedCashExact);
      expect(cloudSummary.expected_card_total_piasters).toBe(5700);
      expect(cloudSummary.expected_wallet_total_piasters).toBe(0);
      expect(cloudSummary.expected_instapay_total_piasters).toBe(5700);
      expect(cloudSummary.gl_vat_output_net_piasters).toBe(4368);
      expect(cloudSummary.gl_vat_output_net_piasters).toBe(localSummary.order_vat_piasters);

      // Even 1 piaster drift MUST fail parity
      const onePiasterOffParity = verifyOwnerDashboardParity(localSummary, {
        ...cloudSummary,
        expected_cash_total_piasters: cloudSummary.expected_cash_total_piasters + 1,
      });
      expect(onePiasterOffParity.ok).toBe(false);
      expect(onePiasterOffParity.mismatches).toEqual([
        {
          field: 'expected_cash_total_piasters',
          local_value: expectedCashExact,
          cloud_value: expectedCashExact + 1,
          diff: 1,
        },
      ]);

      // 9. Unrecoverable cloud error leaves row in sync_outbox with status='failed' & explicit error (never deleted)
      const permFailKey = 'sync:permanent_reject:audit_check';
      enqueueSyncOutboxRecord(db, {
        deviceId: 'device_srv_br1',
        actionName: 'sync.shift_event.append',
        payload: {
          id: 'perm_test_1',
          branch_id: 'branch_br2_synthetic',
          shift_id: 'sh_synthetic',
          event_type: 'open',
          amount_piasters: 0,
          created_at: '2026-04-10T23:59:00Z',
        },
        idempotencyKey: permFailKey,
      });
      transport.failAlwaysForKey(permFailKey, 'SUPABASE_SCHEMA_CONSTRAINT_VIOLATION');

      const syncPermFail = await engine.syncOnce();
      expect(syncPermFail.failed).toBe(1);

      const permFailedRows = engine.listOutboxRows('failed');
      expect(permFailedRows.length).toBe(1);
      expect(permFailedRows[0]?.idempotency_key).toBe(permFailKey);
      expect(permFailedRows[0]?.error).toBe('SUPABASE_SCHEMA_CONSTRAINT_VIOLATION');

      // 10. Contract verification of SupabaseHttpCloudSyncTransport without network access
      const httpTransport = new SupabaseHttpCloudSyncTransport({
        baseUrl: 'https://example.supabase.invalid',
        apiKey: 'offline-test-key',
        fetchImpl: (_url, init) => {
          const headers = init?.headers ?? {};
          expect(headers['Prefer']).toBe('resolution=ignore-duplicates,return=representation');
          return Promise.resolve({
            ok: true,
            status: 201,
            text: () => Promise.resolve('[]'),
          });
        },
      });
      const httpRes = await httpTransport.pushRecord({
        outbox_id: 'sb_out_1',
        device_id: 'device_srv_br1',
        action_name: 'sync.shift_event.append',
        idempotency_key: 'sb_idem_1',
        payload_json: '{}',
        created_at: '2026-04-10T23:59:00Z',
      });
      expect(httpRes.outcome).toBe('duplicate_noop');
    } finally {
      db.close();
    }
  });
});
