import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import { executeRegisteredAction, hashPinOrPassword } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  CloudSyncEngine,
  InMemoryCloudSyncTransport,
  captureBranchStockToSyncOutbox,
  computeCloudBranchStockMatrix,
  verifyBranchStockMatrixParity,
} from '@nexcore/sync-engine';
import {
  NexCorePluginHarness,
  approveAndExecuteProposal,
  createDryRunProposal,
  listProposals,
  rejectProposal,
  scanPluginDirectory,
  scanSourceForBoundaryViolations,
} from '@nexcore/plugin-harness';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Milestone 1: Plugin Harness, Multi-Branch NexStock, Retail Price Lock, NexCRM & NexPilot Proposals', () => {
  it(
    'enforces plugin isolation, multi-branch transfers & stock parity, price/below-cost locks, NexCRM sync, and PIN-gated AI proposals',
    { timeout: 30000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-m1-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'm1.sqlite') });

      try {
        applySchemaAndSeeds(db);

        // 1. Static Build-Time Boundary Guard verification
        const realPluginsDir = path.resolve(process.cwd(), 'packages/plugin-harness/src/plugins');
        const realScan = scanPluginDirectory(realPluginsDir);
        expect(realScan.ok).toBe(true);
        expect(realScan.scanned_files).toBeGreaterThanOrEqual(1);
        expect(realScan.violations).toEqual([]);

        const rogueViolations = scanSourceForBoundaryViolations(
          'plugins/rogue-ai-plugin.ts',
          `db.prepare("INSERT INTO journal_entries (id) VALUES ('hack')").run();\n` +
            `db.prepare("UPDATE stock_movements SET quantity_delta_base_units = 999").run();`,
        );
        expect(rogueViolations.length).toBe(2);
        expect(rogueViolations[0]?.table_name).toBe('journal_entries');
        expect(rogueViolations[1]?.table_name).toBe('stock_movements');

        // 2. Setup users with real Argon2id PINs, second branch (Nasr City), and central warehouse
        const mgrHash = hashPinOrPassword('9988');
        const cshHash = hashPinOrPassword('1234');
        db.prepare(
          `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
           VALUES
             ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z'),
             ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', ?, 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
        ).run(mgrHash, cshHash);

        db.prepare(
          `INSERT INTO branches (
             id, organization_id, code, name, address, phone, cashier_max_shift_discount_piasters,
             is_active, created_at
           ) VALUES ('branch_nasr', 'org_default', 'BR-NASR', 'فرع مدينة نصر', 'مدينة نصر - القاهرة', '01000000002', 20000, 1, '2026-01-01T00:00:00Z')`,
        ).run();

        db.prepare(
          `INSERT INTO warehouses (id, branch_id, name, is_default_prep_warehouse, is_active, created_at)
           VALUES
             ('wh_central', 'branch_br1', 'المخزن الرئيسي', 0, 1, '2026-01-01T00:00:00Z'),
             ('wh_nasr', 'branch_nasr', 'مخزن مدينة نصر', 1, 1, '2026-01-01T00:00:00Z')`,
        ).run();

        db.prepare(
          `INSERT INTO devices (
             id, branch_id, code, name, device_type, device_token_hash, last_sequence_number, is_active, created_at
           ) VALUES ('device_nasr_1', 'branch_nasr', 'DEV-NASR-SRV', 'كاشير مدينة نصر', 'server', 'tok_nasr', 0, 1, '2026-01-01T00:00:00Z')`,
        ).run();

        // Seed two retail SKU-per-variant items (Black Tee Size L & M)
        db.prepare(
          `INSERT INTO items (
            id, sku, barcode, name, category_id, item_type, base_unit, purchase_unit_name,
            conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
            reorder_level_base_units, prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
          ) VALUES
            ('item_tee_blk_l', 'TEE-BLK-L', '6220001000011', 'تيشيرت قطن أسود — مقاس L', 'cat_default', 'ready_item', 'piece', 'piece', 1, 20000000, 45000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
            ('item_tee_blk_m', 'TEE-BLK-M', '6220001000028', 'تيشيرت قطن أسود — مقاس M', 'cat_default', 'ready_item', 'piece', 'piece', 1, 20000000, 45000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z')`,
        ).run();

        // 3. Plugin Harness presets (Retail vs F&B) + dependency guard
        const harness = new NexCorePluginHarness();
        harness.applyVerticalPreset(db, 'branch_br1', 'retail', {
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKeyPrefix: 'm1_retail',
        });
        expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexcash')).toBe(true);
        expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexcrm')).toBe(true);
        expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexkitchen')).toBe(false);

        const retailRoutes = harness
          .getActiveUiSlots(db, 'branch_br1', 'sidebar_route')
          .map((s) => s.route);
        expect(retailRoutes).toContain('/pos');
        expect(retailRoutes).toContain('/stock');
        expect(retailRoutes).toContain('/customers');
        expect(retailRoutes).not.toContain('/kds');

        harness.applyVerticalPreset(db, 'branch_br1', 'fnb', {
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKeyPrefix: 'm1_fnb',
        });
        const fnbRoutes = harness
          .getActiveUiSlots(db, 'branch_br1', 'sidebar_route')
          .map((s) => s.route);
        expect(fnbRoutes).toContain('/kds');

        // 4. Opening stock across Central (50), Maadi (wh_br1_main = 8), Nasr City (wh_nasr = 2)
        const openStock = (warehouseId: string, itemId: string, qty: number, key: string) => {
          executeRegisteredAction(
            'inventory.stock.opening',
            {
              warehouse_id: warehouseId,
              item_id: itemId,
              qty_base_units: qty,
              unit_cost_milli_piasters: 20000000,
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_owner_default',
              deviceId: 'device_srv_br1',
              idempotencyKey: key,
            },
          );
        };

        openStock('wh_central', 'item_tee_blk_l', 50, 'm1-open-c-l');
        openStock('wh_central', 'item_tee_blk_m', 30, 'm1-open-c-m');
        openStock('wh_br1_main', 'item_tee_blk_l', 8, 'm1-open-m-l');
        openStock('wh_nasr', 'item_tee_blk_l', 2, 'm1-open-n-l');

        // Verify Multi-Branch Stock Matrix
        const matrixBefore = executeRegisteredAction(
          'inventory.stock.branchMatrix',
          { search: '6220001000011' },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ).data as {
          items: Array<{
            item_id: string;
            total_on_hand_base_units: number;
            is_low_stock: boolean;
            by_warehouse: Array<{ warehouse_id: string; on_hand_base_units: number; is_low_stock: boolean }>;
          }>;
        };

        expect(matrixBefore.items.length).toBe(1);
        expect(matrixBefore.items[0]?.total_on_hand_base_units).toBe(60);
        expect(matrixBefore.items[0]?.is_low_stock).toBe(true);
        const nasrCellBefore = matrixBefore.items[0]?.by_warehouse.find(
          (w) => w.warehouse_id === 'wh_nasr',
        );
        expect(nasrCellBefore?.on_hand_base_units).toBe(2);
        expect(nasrCellBefore?.is_low_stock).toBe(true);

        // 5. Two-step inter-branch transfer (Central -> Nasr City: dispatch 10, receive 9 -> variance 1)
        const dispatched = executeRegisteredAction(
          'inventory.transfer.dispatch',
          {
            from_warehouse_id: 'wh_central',
            to_warehouse_id: 'wh_nasr',
            items: [{ item_id: 'item_tee_blk_l', quantity_base_units: 10 }],
            notes: 'توريد لفرع مدينة نصر',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'm1-trf-disp-1',
          },
        ).data as { transfer_id: string; status: string; total_units_dispatched: number };
        expect(dispatched.status).toBe('in_transit');
        expect(dispatched.total_units_dispatched).toBe(10);

        const matrixInTransit = executeRegisteredAction(
          'inventory.stock.branchMatrix',
          { search: 'TEE-BLK-L' },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ).data as {
          in_transit_transfers_count: number;
          items: Array<{
            total_in_transit_base_units: number;
            by_warehouse: Array<{ warehouse_id: string; on_hand_base_units: number; in_transit_in_base_units: number }>;
          }>;
        };
        expect(matrixInTransit.in_transit_transfers_count).toBe(1);
        expect(
          matrixInTransit.items[0]?.by_warehouse.find((w) => w.warehouse_id === 'wh_central')
            ?.on_hand_base_units,
        ).toBe(40);
        expect(
          matrixInTransit.items[0]?.by_warehouse.find((w) => w.warehouse_id === 'wh_nasr')
            ?.in_transit_in_base_units,
        ).toBe(10);

        const received = executeRegisteredAction(
          'inventory.transfer.confirmReceive',
          {
            transfer_id: dispatched.transfer_id,
            received_items: [{ item_id: 'item_tee_blk_l', received_quantity_base_units: 9 }],
            notes: 'استلام 9 قطع — قطعة ناقصة في النقل',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'm1-trf-recv-1',
          },
        ).data as { status: string; total_units_received: number; total_shortage_units: number };
        expect(received.status).toBe('received_with_variance');
        expect(received.total_units_received).toBe(9);
        expect(received.total_shortage_units).toBe(1);

        // Double receiving must fail
        expect(() =>
          executeRegisteredAction(
            'inventory.transfer.confirmReceive',
            { transfer_id: dispatched.transfer_id },
            {
              db,
              actorType: 'user',
              actorId: 'user_manager_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'm1-trf-recv-dup',
            },
          ),
        ).toThrow(/TRANSFER_ALREADY_FINALIZED/);

        // 6. Barcode lookup, NexCRM customer upsert, POS Price Lock & Below-Cost Guard, and POS -> Stock -> CRM end-to-end flow
        const barcodeLookup = executeRegisteredAction(
          'pos.item.lookupByBarcode',
          { code: '6220001000011', branch_id: 'branch_br1' },
          { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1' },
        ).data as { found: boolean; item: { id: string; on_hand_base_units: number } | null };
        expect(barcodeLookup.found).toBe(true);
        expect(barcodeLookup.item?.id).toBe('item_tee_blk_l');
        expect(barcodeLookup.item?.on_hand_base_units).toBe(8);

        const cust = executeRegisteredAction(
          'crm.customer.upsert',
          { name: 'أحمد محمود', phone: '01012345678', address: 'المعادي' },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'm1-cust-1',
          },
        ).data as { customer_id: string; phone_last4: string; created: boolean };
        expect(cust.created).toBe(true);
        expect(cust.phone_last4).toBe('5678');

        const shift = executeRegisteredAction(
          'pos.shift.open',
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
            idempotencyKey: 'm1-shift-open',
          },
        ).data as { shift_id: string };

        const ord = executeRegisteredAction(
          'pos.order.create',
          {
            branch_id: 'branch_br1',
            shift_id: shift.shift_id,
            order_type: 'takeaway',
            customer_id: cust.customer_id,
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'm1-ord-1',
          },
        ).data as { order_id: string };

        const added = executeRegisteredAction(
          'pos.order.addItems',
          { order_id: ord.order_id, items: [{ item_id: 'item_tee_blk_l', quantity: 2 }] },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'm1-add-1',
          },
        ).data as { added_order_item_ids: string[] };
        const orderItemId = added.added_order_item_ids[0] ?? '';

        // Cashier price override without Manager PIN must be blocked (Price Lock)
        expect(() =>
          executeRegisteredAction(
            'pos.order.overrideItemPrice',
            {
              order_id: ord.order_id,
              order_item_id: orderItemId,
              new_unit_price_piasters: 40000,
              reason: 'خصم يدوي من الكاشير',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'm1-price-block-1',
            },
          ),
        ).toThrow(/PRICE_LOCK_VIOLATION/);

        // Below-cost price override must be blocked unless explicit allow_below_cost + Manager PIN
        expect(() =>
          executeRegisteredAction(
            'pos.order.overrideItemPrice',
            {
              order_id: ord.order_id,
              order_item_id: orderItemId,
              new_unit_price_piasters: 15000,
              reason: 'بيع تحت التكلفة',
              approved_by: 'user_manager_1',
              approver_pin: '9988',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'm1-price-block-cost',
            },
          ),
        ).toThrow(/BELOW_COST_PRICE_BLOCKED/);

        // Below-cost discount without Manager PIN must be blocked
        expect(() =>
          executeRegisteredAction(
            'pos.order.applyDiscount',
            {
              order_id: ord.order_id,
              discount_type: 'amount',
              value: 60000,
              reason: 'خصم تحت التكلفة',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'm1-disc-block-cost',
            },
          ),
        ).toThrow(/BELOW_COST_SALE_BLOCKED/);

        // Valid Manager PIN price override (above cost: 42,000 piasters) succeeds
        const priceOk = executeRegisteredAction(
          'pos.order.overrideItemPrice',
          {
            order_id: ord.order_id,
            order_item_id: orderItemId,
            new_unit_price_piasters: 42000,
            reason: 'سعر عرض خاص معتمد من المدير',
            approved_by: 'user_manager_1',
            approver_pin: '9988',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'm1-price-ok',
          },
        ).data as { total_piasters: number; new_unit_price_piasters: number };
        expect(priceOk.new_unit_price_piasters).toBe(42000);

        // Pay & complete -> deducts Maadi warehouse (8 -> 6) and updates NexCRM automatically
        executeRegisteredAction(
          'pos.order.payAndComplete',
          {
            order_id: ord.order_id,
            payments: [{ payment_method: 'cash', amount_piasters: priceOk.total_piasters }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'm1-pay-1',
          },
        );

        const afterSaleLookup = executeRegisteredAction(
          'pos.item.lookupByBarcode',
          { code: '6220001000011', branch_id: 'branch_br1' },
          { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1' },
        ).data as { item: { on_hand_base_units: number } | null };
        expect(afterSaleLookup.item?.on_hand_base_units).toBe(6);

        const crmLookup = executeRegisteredAction(
          'crm.customer.lookup',
          { query: '5678' },
          { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1' },
        ).data as {
          matches: Array<{
            customer_id: string;
            orders_count: number;
            total_spent_piasters: number;
            loyalty_points: number;
            whatsapp_url: string;
          }>;
        };
        expect(crmLookup.matches.length).toBe(1);
        expect(crmLookup.matches[0]?.customer_id).toBe(cust.customer_id);
        expect(crmLookup.matches[0]?.orders_count).toBe(1);
        expect(crmLookup.matches[0]?.total_spent_piasters).toBe(priceOk.total_piasters);
        expect(crmLookup.matches[0]?.loyalty_points).toBe(Math.floor(priceOk.total_piasters / 1000));
        expect(crmLookup.matches[0]?.whatsapp_url).toContain('https://wa.me/201012345678?text=');

        // 7. NexPilot Dry-Run AI Proposal Gate: zero mutation on dry-run, blocks cashier/wrong PIN, executes only on Manager PIN
        const proposal = createDryRunProposal(db, {
          branchId: 'branch_br1',
          actionName: 'inventory.transfer.dispatch',
          payload: {
            from_warehouse_id: 'wh_central',
            to_warehouse_id: 'wh_br1_main',
            items: [{ item_id: 'item_tee_blk_m', quantity_base_units: 5 }],
            notes: 'اقتراح ذكي لتغذية فرع المعادي',
          },
          proposedByAgentId: 'nexpilot_agent_1',
          summaryAr: 'تحويل 5 قطع تيشيرت أسود مقاس M من المخزن الرئيسي إلى فرع المعادي',
        });
        expect(proposal.status).toBe('pending_approval');

        // Central stock for TEE-BLK-M MUST still be 30 (dry-run rolled back cleanly)
        const centralMBeforeApprove = db
          .prepare(
            "SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty FROM stock_movements WHERE warehouse_id = 'wh_central' AND item_id = 'item_tee_blk_m'",
          )
          .get() as unknown as { qty: number };
        expect(Number(centralMBeforeApprove.qty)).toBe(30);

        // Cashier cannot approve AI proposal
        expect(() =>
          approveAndExecuteProposal(db, {
            proposalId: proposal.proposal_id,
            approverUserId: 'user_cashier_1',
            approverPin: '1234',
            deviceId: 'device_srv_br1',
          }),
        ).toThrow(/APPROVER_ROLE_FORBIDDEN/);

        // Wrong Manager PIN is rejected
        expect(() =>
          approveAndExecuteProposal(db, {
            proposalId: proposal.proposal_id,
            approverUserId: 'user_manager_1',
            approverPin: '0000',
            deviceId: 'device_srv_br1',
          }),
        ).toThrow(/APPROVER_PIN_INVALID/);

        // Valid Manager PIN executes the transfer and records audit_id
        const executedProp = approveAndExecuteProposal(db, {
          proposalId: proposal.proposal_id,
          approverUserId: 'user_manager_1',
          approverPin: '9988',
          deviceId: 'device_srv_br1',
        });
        expect(executedProp.status).toBe('executed');
        expect(executedProp.decided_by_user_id).toBe('user_manager_1');
        expect(executedProp.executed_audit_id).toBeTruthy();

        const centralMAfterApprove = db
          .prepare(
            "SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty FROM stock_movements WHERE warehouse_id = 'wh_central' AND item_id = 'item_tee_blk_m'",
          )
          .get() as unknown as { qty: number };
        expect(Number(centralMAfterApprove.qty)).toBe(25);

        // Rejecting a second proposal leaves DB untouched
        const prop2 = createDryRunProposal(db, {
          branchId: 'branch_br1',
          actionName: 'inventory.transfer.dispatch',
          payload: {
            from_warehouse_id: 'wh_central',
            to_warehouse_id: 'wh_nasr',
            items: [{ item_id: 'item_tee_blk_m', quantity_base_units: 3 }],
          },
          proposedByAgentId: 'nexpilot_agent_1',
          summaryAr: 'تحويل تجريبي مرفوض',
        });
        const rejected = rejectProposal(db, {
          proposalId: prop2.proposal_id,
          reviewerUserId: 'user_manager_1',
          reason: 'غير مطلوب حالياً',
        });
        expect(rejected.status).toBe('rejected');
        expect(listProposals(db, { branchId: 'branch_br1' }).length).toBe(2);

        // 8. Cloud Sync Multi-Branch Stock Matrix Parity (0-piece variance across both branches!)
        captureBranchStockToSyncOutbox(db, { branchId: 'branch_br1', deviceId: 'device_srv_br1' });
        captureBranchStockToSyncOutbox(db, {
          branchId: 'branch_nasr',
          deviceId: 'device_nasr_1',
        });

        const transport = new InMemoryCloudSyncTransport();
        const engine = new CloudSyncEngine({ db, transport, batchSize: 500 });
        const syncRes = await engine.syncOnce();
        expect(syncRes.failed).toBe(0);

        const cloudStockMatrix = computeCloudBranchStockMatrix(transport.getRecords());
        const stockParity = verifyBranchStockMatrixParity(db, cloudStockMatrix);
        expect(stockParity.ok).toBe(true);
        expect(stockParity.mismatches).toEqual([]);
        expect(cloudStockMatrix.warehouses.length).toBe(3);
      } finally {
        db.close();
      }
    },
  );
});
