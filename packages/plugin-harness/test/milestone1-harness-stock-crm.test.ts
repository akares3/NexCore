import { execFileSync } from 'node:child_process';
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
  CRM_VIP_MIN_ORDERS,
  CRM_VIP_MIN_SPENT_PIASTERS,
  NexCorePluginHarness,
  NexCorePluginRuntime,
  approveAndExecuteProposal,
  computeCustomerLoyaltySummary,
  computePhoneSearchHmac,
  createDryRunProposal,
  listCustomerSummaries,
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

  it(
    'P7-T01: Everything-is-a-Plugin runtime (ctx.effect, inject order, reverse-dependency block, emit/waterfall/bail, CapabilitySeam), multiline boundary-guard + lint-plugin-boundaries.mjs, and RBAC/audit proposal reject & approve',
    { timeout: 30000 },
    () => {
      // 1. Everything-is-a-Plugin Runtime verification
      const runtime = new NexCorePluginRuntime();
      const seamNames = runtime.listSeams().map((s) => s.name);
      expect(seamNames).toContain('printTransport');
      expect(seamNames).toContain('cloudSyncTransport');
      expect(seamNames).toContain('nexpilotProvider');
      expect(seamNames).toContain('sessionStore');

      // Missing dependency must fail topological inject check
      expect(() =>
        runtime.use({
          id: 'plugin.dependent',
          inject: ['service.formatter'],
          setup() {
            return;
          },
        }),
      ).toThrow(/PLUGIN_MISSING_DEPENDENCY/);

      const teardownOrder: string[] = [];
      runtime.use({
        id: 'plugin.base',
        setup(ctx) {
          ctx.provide('service.formatter', {
            format: (v: number) => `${v} EGP`,
          });
          ctx.effect(() => {
            teardownOrder.push('base-effect-1');
          });
          ctx.effect(() => {
            teardownOrder.push('base-effect-2');
          });
        },
      });

      const emittedLog: string[] = [];
      runtime.use({
        id: 'plugin.dependent',
        inject: ['service.formatter'],
        setup(ctx) {
          const fmt = ctx.get<{ format: (v: number) => string }>('service.formatter');
          expect(fmt.format(100)).toBe('100 EGP');

          ctx.on('audit:ping', (msg: string) => {
            emittedLog.push(msg);
          });
          ctx.on('price:waterfall', (price: number, factor: number) => price * factor);
          ctx.on('auth:bail', (role: string) => (role === 'owner' ? 'ALLOW' : undefined));

          ctx.registerProvider('nexpilotProvider', 'local-llama', { model: 'llama-3-local' }, { priority: 10 });
          ctx.registerProvider('nexpilotProvider', 'cloud-fallback', { model: 'cloud' }, { priority: 1 });

          ctx.effect(() => {
            teardownOrder.push('dep-effect-1');
          });
          return () => {
            teardownOrder.push('dep-return-disposer');
          };
        },
      });

      runtime.emit('audit:ping', 'hello-plugin');
      expect(emittedLog).toEqual(['hello-plugin']);
      expect(runtime.waterfall('price:waterfall', 50, 2)).toBe(100);
      expect(runtime.bail<string>('auth:bail', 'owner')).toBe('ALLOW');
      expect(runtime.bail<string>('auth:bail', 'cashier')).toBeUndefined();
      expect(runtime.resolveProvider<{ model: string }>('nexpilotProvider').model).toBe('llama-3-local');

      // Reverse-dependency protection on unload
      expect(() => runtime.unload('plugin.base')).toThrow(/PLUGIN_HAS_ACTIVE_DEPENDENTS/);

      // Unload dependent -> LIFO effects run, hooks & seam providers cleaned up
      runtime.unload('plugin.dependent');
      expect(teardownOrder).toEqual(['dep-return-disposer', 'dep-effect-1']);
      expect(() => runtime.resolveProvider('nexpilotProvider')).toThrow(/CAPABILITY_SEAM_NO_PROVIDER/);
      runtime.emit('audit:ping', 'after-unload');
      expect(emittedLog).toEqual(['hello-plugin']);

      // Now unloading base succeeds and removes provided service
      runtime.unload('plugin.base');
      expect(runtime.has('service.formatter')).toBe(false);
      expect(teardownOrder).toEqual([
        'dep-return-disposer',
        'dep-effect-1',
        'base-effect-2',
        'base-effect-1',
      ]);

      // 2. Multiline boundary-guard comment stripping & CLI lint-plugin-boundaries.mjs
      const multilineSample = [
        '// INSERT INTO journal_entries (id) VALUES ("commented")',
        '/* UPDATE stock_movements SET quantity_delta_base_units = 0 */',
        'const safeUrl = "https://wa.me/2010";',
        'db.prepare(`INSERT INTO',
        '  journal_entries (id) VALUES ("hack")`).run();',
        'db.prepare(`UPDATE',
        '  audit_logs SET reason = "tamper"`).run();',
      ].join('\n');

      const violations = scanSourceForBoundaryViolations('plugins/multiline-rogue.ts', multilineSample);
      expect(violations.length).toBe(2);
      expect(violations[0]?.table_name).toBe('journal_entries');
      expect(violations[0]?.line).toBe(4);
      expect(violations[1]?.table_name).toBe('audit_logs');
      expect(violations[1]?.line).toBe(6);

      const lintCliOut = execFileSync(
        'node',
        [path.resolve(process.cwd(), 'scripts/lint-plugin-boundaries.mjs')],
        { encoding: 'utf8' },
      );
      const lintReport = JSON.parse(lintCliOut) as { ok: boolean; violations: unknown[] };
      expect(lintReport.ok).toBe(true);
      expect(lintReport.violations).toEqual([]);

      // 3. DB setup for Plugin Harness reverse-dependency block, audited plugin toggle, & RBAC proposal gate
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p7-t01-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'p7-t01.sqlite') });
      try {
        applySchemaAndSeeds(db);
        const mgrHash = hashPinOrPassword('9988');
        const cshHash = hashPinOrPassword('1234');
        db.prepare(
          `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
           VALUES
             ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z'),
             ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', ?, 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
        ).run(mgrHash, cshHash);

        const harness = new NexCorePluginHarness();
        harness.applyVerticalPreset(db, 'branch_br1', 'retail', {
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        });

        // Cannot disable nexcore.plugin.nexstock while nexcash & nexpulse depend on it
        expect(() =>
          harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexstock', false, {
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
          }),
        ).toThrow(/PLUGIN_HAS_ACTIVE_DEPENDENTS/);

        // Disabling standalone plugin (nexpilot) records core.plugin.toggle in audit_logs
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexpilot', false, {
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        });
        const toggleAudit = db
          .prepare(
            "SELECT action_name, entity_id FROM audit_logs WHERE action_name = 'core.plugin.toggle' AND entity_id = 'branch_br1:nexcore.plugin.nexpilot'",
          )
          .get() as { action_name: string; entity_id: string } | undefined;
        expect(toggleAudit?.action_name).toBe('core.plugin.toggle');

        // Privilege escalation guard on createDryRunProposal with cashier actorId
        expect(() =>
          createDryRunProposal(db, {
            branchId: 'branch_br1',
            actionName: 'inventory.branch.setup',
            payload: { name: 'Unauthorized Branch' },
            proposedByAgentId: 'nexpilot_agent',
            summaryAr: 'إنشاء فرع بدون صلاحية',
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
          }),
        ).toThrow(/RBAC_DENIED/);

        // Create valid proposal via system dry-run
        const prop = createDryRunProposal(db, {
          branchId: 'branch_br1',
          actionName: 'inventory.category.create',
          payload: { name: 'مشروبات ساخنة' },
          proposedByAgentId: 'nexpilot_agent',
          summaryAr: 'إضافة تصنيف مشروبات ساخنة',
        });
        const propCreateAudit = db
          .prepare(
            "SELECT action_name, entity_id FROM audit_logs WHERE action_name = 'nexpilot.proposal.create' AND entity_id = ?",
          )
          .get(prop.proposal_id) as { action_name: string; entity_id: string } | undefined;
        expect(propCreateAudit?.entity_id).toBe(prop.proposal_id);

        // Cashier or missing reviewer cannot reject proposal
        expect(() =>
          rejectProposal(db, {
            proposalId: prop.proposal_id,
            reviewerUserId: 'user_cashier_1',
            reason: 'محاولة رفض غير مصرح بها',
          }),
        ).toThrow(/REVIEWER_ROLE_FORBIDDEN/);

        expect(() =>
          rejectProposal(db, {
            proposalId: prop.proposal_id,
            reviewerUserId: 'user_nonexistent',
            reason: 'غير موجود',
          }),
        ).toThrow(/REVIEWER_NOT_FOUND_OR_INACTIVE/);

        // Manager rejection succeeds and writes audit_logs via defineAction
        const rejected = rejectProposal(db, {
          proposalId: prop.proposal_id,
          reviewerUserId: 'user_manager_1',
          reason: 'مؤجل',
          deviceId: 'device_srv_br1',
        });
        expect(rejected.status).toBe('rejected');

        const propRejectAudit = db
          .prepare(
            "SELECT action_name, actor_id, entity_id FROM audit_logs WHERE action_name = 'nexpilot.proposal.reject' AND entity_id = ?",
          )
          .get(prop.proposal_id) as
          | { action_name: string; actor_id: string; entity_id: string }
          | undefined;
        expect(propRejectAudit?.actor_id).toBe('user_manager_1');

        // Second proposal approved with Manager PIN executes cleanly
        const prop2 = createDryRunProposal(db, {
          branchId: 'branch_br1',
          actionName: 'inventory.category.create',
          payload: { name: 'مخبوزات' },
          proposedByAgentId: 'nexpilot_agent',
          summaryAr: 'إضافة تصنيف مخبوزات',
        });
        const approved = approveAndExecuteProposal(db, {
          proposalId: prop2.proposal_id,
          approverUserId: 'user_manager_1',
          approverPin: '9988',
          deviceId: 'device_srv_br1',
          reason: 'اعتماد المدير',
        });
        expect(approved.status).toBe('executed');
        expect(approved.executed_audit_id).toBeTruthy();
      } finally {
        db.close();
      }
    },
  );

  it(
    'P7-T02: 2-step transfer shortage posts balanced shrinkage GL, rolls back on closed period, rejects UNKNOWN_TRANSFER_ITEM, atomic catalog/purchase actions, and stock-sync digest detects edits and reverts',
    { timeout: 30000 },
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p7-t02-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'p7-t02.sqlite') });

      try {
        applySchemaAndSeeds(db);
        const mgrHash = hashPinOrPassword('9988');
        db.prepare(
          `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
           VALUES ('user_manager_1', 'org_default', 'branch_br1', 'Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z')`,
        ).run(mgrHash);

        // 1. Atomic branch setup + category + extra warehouse + item + supplier + purchaseWithGl + settleWithGl
        const branchSetup = executeRegisteredAction(
          'inventory.branch.setup',
          {
            name: 'فرع الزمالك',
            code: 'BR-ZAM',
            preset: 'retail',
            address: 'الزمالك',
            phone: '01099998888',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-br-setup',
          },
        ).data as {
          branch_id: string;
          warehouse_id: string;
          device_id: string;
          tax_policy_id: string;
        };
        expect(branchSetup.branch_id).toBeTruthy();
        expect(branchSetup.warehouse_id).toBeTruthy();

        const extraWh = executeRegisteredAction(
          'inventory.warehouse.create',
          { branch_id: 'branch_br1', name: 'المخزن المركزي' },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-wh-central',
          },
        ).data as { warehouse_id: string };

        const cat = executeRegisteredAction(
          'inventory.category.create',
          { name: 'إكسسوارات' },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-cat',
          },
        ).data as { category_id: string };

        const sup = executeRegisteredAction(
          'inventory.supplier.create',
          { name: 'مورد النيل' },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-sup',
          },
        ).data as { id: string };

        const createdItem = executeRegisteredAction(
          'inventory.item.create',
          {
            sku: 'BAG-LTH-01',
            barcode: '6220002000018',
            name: 'حقيبة جلد',
            category_id: cat.category_id,
            item_type: 'ready_item',
            base_unit: 'piece',
            purchase_unit_name: 'piece',
            conversion_to_base: 1,
            avg_cost_milli_piasters: 20_000_000,
            sale_price_piasters: 35_000,
            reorder_level_base_units: 3,
            prep_station: 'none',
            vat_applicable: 1,
            auto_86_on_zero_stock: 0,
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-item',
          },
        ).data as { id: string };

        const todayStr = new Date().toISOString().slice(0, 10);
        const purchGl = executeRegisteredAction(
          'inventory.purchase.recordWithGl',
          {
            warehouse_id: extraWh.warehouse_id,
            supplier_id: sup.id,
            invoice_number: 'INV-P7-001',
            invoice_date: todayStr,
            lines: [
              {
                item_id: createdItem.id,
                purchase_qty: 20,
                line_net_piasters: 400_000,
                line_vat_piasters: 56_000,
              },
            ],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-purch-gl',
          },
        ).data as { purchase_invoice_id: string; journal_entry_id: string | null; total_piasters: number };
        expect(purchGl.total_piasters).toBe(456_000);
        expect(purchGl.journal_entry_id).toBeTruthy();

        const settleGl = executeRegisteredAction(
          'inventory.purchase.settleWithGl',
          {
            purchase_invoice_id: purchGl.purchase_invoice_id,
            amount_piasters: 200_000,
            paid_from_account_role: 'main_safe',
            settlement_date: todayStr,
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-settle-gl',
          },
        ).data as { status: string; remaining_payable_piasters: number; journal_entry_id: string };
        expect(settleGl.status).toBe('partially_paid');
        expect(settleGl.remaining_payable_piasters).toBe(256_000);
        expect(settleGl.journal_entry_id).toBeTruthy();

        // 2. Duplicate item_id in dispatch rejected
        expect(() =>
          executeRegisteredAction(
            'inventory.transfer.dispatch',
            {
              from_warehouse_id: extraWh.warehouse_id,
              to_warehouse_id: branchSetup.warehouse_id,
              items: [
                { item_id: createdItem.id, quantity_base_units: 2 },
                { item_id: createdItem.id, quantity_base_units: 3 },
              ],
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_manager_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'p7-t02-trf-dup',
            },
          ),
        ).toThrow(/DUPLICATE_TRANSFER_ITEM/);

        // Dispatch 10 units @ 20,000 piasters/unit from central -> Zamalek
        const trf1 = executeRegisteredAction(
          'inventory.transfer.dispatch',
          {
            from_warehouse_id: extraWh.warehouse_id,
            to_warehouse_id: branchSetup.warehouse_id,
            items: [{ item_id: createdItem.id, quantity_base_units: 10 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-trf-1',
          },
        ).data as { transfer_id: string };

        // Reject UNKNOWN_TRANSFER_ITEM on confirmReceive
        expect(() =>
          executeRegisteredAction(
            'inventory.transfer.confirmReceive',
            {
              transfer_id: trf1.transfer_id,
              received_items: [{ item_id: 'item_does_not_exist', received_quantity_base_units: 1 }],
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_manager_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'p7-t02-trf-unk',
            },
          ),
        ).toThrow(/UNKNOWN_TRANSFER_ITEM/);

        // Confirm receive 8 -> shortage 2 units => 40,000 piasters balanced shrinkage GL
        const recv1 = executeRegisteredAction(
          'inventory.transfer.confirmReceive',
          {
            transfer_id: trf1.transfer_id,
            received_items: [{ item_id: createdItem.id, received_quantity_base_units: 8 }],
            notes: 'عجز قطعتين أثناء النقل',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-recv-1',
          },
        ).data as {
          status: string;
          total_shortage_units: number;
          shortage_journal_entry_id: string | null;
        };

        expect(recv1.status).toBe('received_with_variance');
        expect(recv1.total_shortage_units).toBe(2);
        expect(recv1.shortage_journal_entry_id).toBeTruthy();

        const jeRow = db
          .prepare('SELECT branch_id, reference_type, reference_id FROM journal_entries WHERE id = ?')
          .get(recv1.shortage_journal_entry_id ?? '') as
          | { branch_id: string; reference_type: string; reference_id: string }
          | undefined;
        expect(jeRow?.branch_id).toBe(branchSetup.branch_id);
        expect(jeRow?.reference_type).toBe('stock_transfer');
        expect(jeRow?.reference_id).toBe(trf1.transfer_id);

        const jeLines = db
          .prepare(
            `SELECT a.system_role, jl.debit_piasters, jl.credit_piasters
             FROM journal_lines jl
             JOIN accounts a ON a.id = jl.account_id
             WHERE jl.journal_entry_id = ?`,
          )
          .all(recv1.shortage_journal_entry_id ?? '') as Array<{
          system_role: string;
          debit_piasters: number;
          credit_piasters: number;
        }>;
        expect(jeLines).toEqual(
          expect.arrayContaining([
            { system_role: 'inventory_waste_adjustment', debit_piasters: 40_000, credit_piasters: 0 },
            { system_role: 'inventory_asset', debit_piasters: 0, credit_piasters: 40_000 },
          ]),
        );

        // 3. Closed-period transfer shortage rollback (stock movement & transfer state MUST roll back!)
        const trf2 = executeRegisteredAction(
          'inventory.transfer.dispatch',
          {
            from_warehouse_id: extraWh.warehouse_id,
            to_warehouse_id: branchSetup.warehouse_id,
            items: [{ item_id: createdItem.id, quantity_base_units: 5 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_manager_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-trf-2',
          },
        ).data as { transfer_id: string };

        const nowYear = Number.parseInt(todayStr.slice(0, 4), 10);
        const nowMonth = Number.parseInt(todayStr.slice(5, 7), 10);
        db.prepare(
          `UPDATE accounting_periods SET status = 'closed', closed_at = ? WHERE branch_id = ? AND year = ? AND month = ?`,
        ).run(new Date().toISOString(), branchSetup.branch_id, nowYear, nowMonth);

        expect(() =>
          executeRegisteredAction(
            'inventory.transfer.confirmReceive',
            {
              transfer_id: trf2.transfer_id,
              received_items: [{ item_id: createdItem.id, received_quantity_base_units: 4 }],
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_manager_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'p7-t02-recv-closed',
            },
          ),
        ).toThrow(/closed accounting period/i);

        // Verify rollback: zero transfer_in movements for trf2 and transfer still in_transit
        const trf2InMoves = db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM stock_movements WHERE reference_type = 'stock_transfer' AND reference_id = ? AND movement_type = 'transfer_in'",
          )
          .get(trf2.transfer_id) as { cnt: number };
        expect(trf2InMoves.cnt).toBe(0);

        const trf2Setting = db
          .prepare('SELECT value_json FROM settings WHERE key = ?')
          .get(`stock_transfer:${trf2.transfer_id}`) as { value_json: string };
        expect((JSON.parse(trf2Setting.value_json) as { status: string }).status).toBe('in_transit');

        // 4. Stock-sync digest uniqueness across edits AND reverts
        const cap1 = captureBranchStockToSyncOutbox(db, {
          branchId: 'branch_br1',
          deviceId: 'device_srv_br1',
        });
        expect(cap1.enqueued).toBeGreaterThan(0);

        const capSame = captureBranchStockToSyncOutbox(db, {
          branchId: 'branch_br1',
          deviceId: 'device_srv_br1',
        });
        expect(capSame.enqueued).toBe(0);

        // Edit item name via audited inventory.item.update
        executeRegisteredAction(
          'inventory.item.update',
          {
            item_id: createdItem.id,
            name: 'حقيبة جلد فاخرة',
            color: '#0F766E',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-upd-1',
          },
        );
        const capEdit = captureBranchStockToSyncOutbox(db, {
          branchId: 'branch_br1',
          deviceId: 'device_srv_br1',
        });
        expect(capEdit.enqueued).toBe(1);

        // Revert item name back to original -> MUST still generate a fresh outbox event!
        executeRegisteredAction(
          'inventory.item.update',
          {
            item_id: createdItem.id,
            name: 'حقيبة جلد',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t02-upd-revert',
          },
        );
        const capRevert = captureBranchStockToSyncOutbox(db, {
          branchId: 'branch_br1',
          deviceId: 'device_srv_br1',
        });
        expect(capRevert.enqueued).toBe(1);
      } finally {
        db.close();
      }
    },
  );

  it(
    'P7-T03: overrideItemPrice single-multiplication with modifiers on qty > 1, ex-VAT net below-cost guard, recipe-item below-cost discount guard, and unified NexCRM VIP & DB-scoped HMAC',
    { timeout: 30000 },
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p7-t03-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'p7-t03.sqlite') });
      const dbB = openDatabase({ dbPath: path.join(dir, 'p7-t03-other.sqlite') });

      try {
        applySchemaAndSeeds(db);
        applySchemaAndSeeds(dbB);

        const mgrHash = hashPinOrPassword('9988');
        const cshHash = hashPinOrPassword('1234');
        db.prepare(
          `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
           VALUES
             ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z'),
             ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', ?, 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
        ).run(mgrHash, cshHash);

        // Seed items:
        // - ready item costing 10,000 piasters (10,000,000 milli) selling at 15,000 gross (14% VAT inclusive)
        // - raw ingredient costing 4,000 piasters/unit (4,000,000 milli)
        // - recipe_item with avg_cost_milli_piasters = 0 selling at 11,400 gross (10,000 net), using 2x ingredient = 8,000 piasters food cost!
        db.prepare(
          `INSERT INTO items (
            id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
            conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
            reorder_level_base_units, prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
          ) VALUES
            ('item_shirt', 'SHIRT-01', 'قميص قطن', 'cat_default', 'ready_item', 'piece', 'piece', 1, 10000000, 15000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
            ('item_beans', 'BEAN-01', 'بن مطحون', 'cat_default', 'raw_ingredient', 'gram', 'gram', 1, 4000000, 0, 0, 'none', 0, 0, 1, '2026-01-01T00:00:00Z'),
            ('item_latte', 'LATTE-01', 'لاتيه', 'cat_default', 'recipe_item', 'piece', 'piece', 1, 0, 11400, 0, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z')`,
        ).run();

        executeRegisteredAction(
          'inventory.recipe.set',
          {
            parent_item_id: 'item_latte',
            variant_key: 'BASE',
            lines: [{ ingredient_item_id: 'item_beans', quantity_base_units: 2, yield_factor_bps: 10000 }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t03-recipe',
          },
        );

        const modGrp = executeRegisteredAction(
          'inventory.modifierGroup.create',
          {
            name: 'تغليف هدايا',
            min_select: 0,
            max_select: 2,
            item_id: 'item_shirt',
            modifiers: [
              {
                name: 'علبة فاخرة',
                modifier_behavior: 'add',
                price_piasters: 500,
                linked_quantity_base_units: 0,
              },
            ],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t03-modgrp',
          },
        ).data as { modifier_ids: string[] };
        const modId = modGrp.modifier_ids[0] ?? '';

        const shift = executeRegisteredAction(
          'pos.shift.open',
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
            idempotencyKey: 'p7-t03-shift',
          },
        ).data as { shift_id: string };

        // 1. Order with qty = 3 + modifier (500/unit => modifiers_total_piasters = 1500)
        const ord1 = executeRegisteredAction(
          'pos.order.create',
          { branch_id: 'branch_br1', shift_id: shift.shift_id, order_type: 'takeaway' },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t03-ord1',
          },
        ).data as { order_id: string };

        const add1 = executeRegisteredAction(
          'pos.order.addItems',
          {
            order_id: ord1.order_id,
            items: [{ item_id: 'item_shirt', quantity: 3, modifier_ids: [modId] }],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t03-add1',
          },
        ).data as { added_order_item_ids: string[] };
        const oiShirtId = add1.added_order_item_ids[0] ?? '';

        // Ex-VAT below-cost check: gross 11,000 has ex-VAT net 9,649 < cost 10,000 -> MUST BLOCK!
        expect(() =>
          executeRegisteredAction(
            'pos.order.overrideItemPrice',
            {
              order_id: ord1.order_id,
              order_item_id: oiShirtId,
              new_unit_price_piasters: 11_000,
              reason: 'اختبار ضريبة القيمة المضافة تحت التكلفة',
              approved_by: 'user_manager_1',
              approver_pin: '9988',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'p7-t03-exvat-block',
            },
          ),
        ).toThrow(/BELOW_COST_PRICE_BLOCKED.*9649.*10000/);

        // Override to 12,000 gross (ex-VAT net 10,526 >= 10,000) -> single multiplication: 12000 * 3 + 1500 = 37,500
        const okOverride = executeRegisteredAction(
          'pos.order.overrideItemPrice',
          {
            order_id: ord1.order_id,
            order_item_id: oiShirtId,
            new_unit_price_piasters: 12_000,
            reason: 'سعر عرض معتمد',
            approved_by: 'user_manager_1',
            approver_pin: '9988',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t03-override-ok',
          },
        ).data as { total_piasters: number };
        expect(okOverride.total_piasters).toBe(37_500);

        const oiRow = db
          .prepare('SELECT line_total_piasters, modifiers_total_piasters FROM order_items WHERE id = ?')
          .get(oiShirtId) as { line_total_piasters: number; modifiers_total_piasters: number };
        expect(oiRow.modifiers_total_piasters).toBe(1500);
        expect(oiRow.line_total_piasters).toBe(37_500);

        // 2. Recipe-item below-cost discount guard (line_food_cost_milli_piasters = 8,000,000 => 8,000 piasters)
        const ordRecipe = executeRegisteredAction(
          'pos.order.create',
          { branch_id: 'branch_br1', shift_id: shift.shift_id, order_type: 'takeaway' },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t03-ord-rec',
          },
        ).data as { order_id: string };

        executeRegisteredAction(
          'pos.order.addItems',
          { order_id: ordRecipe.order_id, items: [{ item_id: 'item_latte', quantity: 1 }] },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_1',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'p7-t03-add-rec',
          },
        );

        // Manager tries 3,000 piaster discount (10,000 - 3,000 = 7,000 < 8,000 recipe cost) without explicit approver override -> BLOCKED!
        expect(() =>
          executeRegisteredAction(
            'pos.order.applyDiscount',
            {
              order_id: ordRecipe.order_id,
              discount_type: 'amount',
              value: 3000,
              reason: 'خصم على وصفة تحت التكلفة',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_manager_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'p7-t03-rec-disc-block',
            },
          ),
        ).toThrow(/BELOW_COST_SALE_BLOCKED/);

        // 3. Unified NexCRM VIP (200_000 / 5) & DB-scoped HMAC
        expect(CRM_VIP_MIN_SPENT_PIASTERS).toBe(200_000);
        expect(CRM_VIP_MIN_ORDERS).toBe(5);

        const priorEnvKey = process.env['NEXCORE_PHONE_HMAC_KEY'];
        delete process.env['NEXCORE_PHONE_HMAC_KEY'];
        try {
          const hmacDbA = computePhoneSearchHmac('01055556666', db);
          const hmacDbB = computePhoneSearchHmac('01055556666', dbB);
          expect(hmacDbA).not.toBe(hmacDbB);
          expect(computePhoneSearchHmac('01055556666', db)).toBe(hmacDbA);

          const cust = executeRegisteredAction(
            'crm.customer.upsert',
            { name: 'سارة علي', phone: '01055556666' },
            {
              db,
              actorType: 'user',
              actorId: 'user_cashier_1',
              deviceId: 'device_srv_br1',
              idempotencyKey: 'p7-t03-cust',
            },
          ).data as { customer_id: string };

          // Insert 4 completed orders totaling 199,000 piasters -> NOT VIP yet
          for (let i = 1; i <= 4; i += 1) {
            db.prepare(
              `INSERT INTO orders (
                id, branch_id, device_id, shift_id, tax_policy_id, order_number, order_type, status,
                customer_id, total_piasters, paid_piasters, amount_due_piasters, idempotency_key, created_by, created_at, completed_at
              ) VALUES (?, 'branch_br1', 'device_srv_br1', ?, 'tax_policy_br1_v1', ?, 'takeaway', 'completed', ?, ?, ?, 0, ?, 'user_cashier_1', ?, ?)`,
            ).run(
              `ord_crm_${i}`,
              shift.shift_id,
              `ORD-CRM-${i}`,
              cust.customer_id,
              i < 4 ? 50_000 : 49_000,
              i < 4 ? 50_000 : 49_000,
              `idem_crm_${i}`,
              `2026-02-0${i}T10:00:00Z`,
              `2026-02-0${i}T10:05:00Z`,
            );
          }

          const beforeVip = computeCustomerLoyaltySummary(db, cust.customer_id);
          expect(beforeVip.orders_count).toBe(4);
          expect(beforeVip.total_spent_piasters).toBe(199_000);
          expect(beforeVip.is_vip).toBe(false);

          // 5th completed order pushes orders_count = 5 & total_spent = 209,000 -> VIP in all views!
          db.prepare(
            `INSERT INTO orders (
              id, branch_id, device_id, shift_id, tax_policy_id, order_number, order_type, status,
              customer_id, total_piasters, paid_piasters, amount_due_piasters, idempotency_key, created_by, created_at, completed_at
            ) VALUES ('ord_crm_5', 'branch_br1', 'device_srv_br1', ?, 'tax_policy_br1_v1', 'ORD-CRM-5', 'takeaway', 'completed', ?, 10000, 10000, 0, 'idem_crm_5', 'user_cashier_1', '2026-02-05T10:00:00Z', '2026-02-05T10:05:00Z')`,
          ).run(shift.shift_id, cust.customer_id);

          const afterVip = computeCustomerLoyaltySummary(db, cust.customer_id);
          expect(afterVip.orders_count).toBe(5);
          expect(afterVip.total_spent_piasters).toBe(209_000);
          expect(afterVip.loyalty_points).toBe(209);
          expect(afterVip.is_vip).toBe(true);

          const listed = listCustomerSummaries(db, { query: '6666' });
          expect(listed.length).toBe(1);
          expect(listed[0]?.is_vip).toBe(true);
          expect(listed[0]?.loyalty_points).toBe(209);
        } finally {
          if (priorEnvKey !== undefined) {
            process.env['NEXCORE_PHONE_HMAC_KEY'] = priorEnvKey;
          }
        }
      } finally {
        db.close();
        dbB.close();
      }
    },
  );
});
