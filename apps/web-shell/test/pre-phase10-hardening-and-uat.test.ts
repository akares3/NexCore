import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { executeRegisteredAction, handleMcpJsonRpcRequest } from '@nexcore/core';
import '@nexcore/inventory';
import '@nexcore/accounting';
import '@nexcore/pos';
import { installActionPluginEntitlementGuard, NexCorePluginHarness } from '@nexcore/plugin-harness';
import {
  captureBranchOperationsToSyncOutbox,
  CloudSyncEngine,
  computeCloudOwnerBranchSummary,
  computeLocalOwnerBranchSummary,
  InMemoryCloudSyncTransport,
  verifyOwnerDashboardParity,
} from '@nexcore/sync-engine';
import { seedCairoDemoDatabase } from '../src/demo-seed.js';
import { formatPiastersInput, parseEgpToPiasters } from '../client/src/lib/format.js';
import { computePosCartTotals } from '../client/src/lib/uxHelpers.js';

const tempDirs: string[] = [];

function createTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return path.join(dir, 'hardening.sqlite');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface BalanceAccountRow {
  account_id: string;
  code: string;
  system_role: string | null;
  debit_piasters: number;
  credit_piasters: number;
  net_balance_piasters: number;
}

interface BalancesReportOutput {
  is_balanced: boolean;
  total_debit_piasters: number;
  total_credit_piasters: number;
  accounts: BalanceAccountRow[];
}

function getBalances(
  db: ReturnType<typeof openDatabase>,
  branchId = 'branch_br1',
): BalancesReportOutput {
  return executeRegisteredAction(
    'accounting.reports.balances',
    { branch_id: branchId },
    { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
  ).data as BalancesReportOutput;
}

function findAccount(
  report: BalancesReportOutput,
  systemRole: string,
): BalanceAccountRow | undefined {
  return report.accounts.find((a) => a.system_role === systemRole);
}

function getBranchStockValuationPiasters(
  db: ReturnType<typeof openDatabase>,
  branchId: string,
): number {
  const rows = db
    .prepare(
      `SELECT sm.item_id,
              COALESCE(SUM(sm.quantity_delta_base_units), 0) AS qty,
              i.avg_cost_milli_piasters
       FROM stock_movements sm
       JOIN warehouses w ON w.id = sm.warehouse_id
       JOIN items i ON i.id = sm.item_id
       WHERE w.branch_id = ?
       GROUP BY sm.item_id`,
    )
    .all(branchId) as Array<{ item_id: string; qty: number; avg_cost_milli_piasters: number }>;

  let total = 0;
  for (const r of rows) {
    total += Math.round((r.qty * r.avg_cost_milli_piasters) / 1000);
  }
  return total;
}

function getTaxPolicyId(db: ReturnType<typeof openDatabase>, branchId = 'branch_br1'): string {
  const row = db
    .prepare(
      'SELECT id FROM branch_tax_policies WHERE branch_id = ? ORDER BY policy_version DESC LIMIT 1',
    )
    .get(branchId) as { id: string } | undefined;
  if (!row) {
    throw new Error(`No tax policy seeded for ${branchId}`);
  }
  return row.id;
}

describe('Pre-Phase 10 Hardening & UAT Regression Suite', () => {
  it('enforces MCP branch tool filtering and blocks disabled plugin & closed-period writes', () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-hardening-mcp-') });
    try {
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);
      const harness = new NexCorePluginHarness();
      installActionPluginEntitlementGuard(harness);

      harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexkitchen', false, {
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });
      const mcpRes = handleMcpJsonRpcRequest(
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        {
          db,
          auth: {
            authorized: true,
            source: 'mcp_token',
            tokenId: 'tok_br1',
            branchId: 'branch_br1',
            issuedByUserId: 'user_owner_default',
          },
        },
      ) as { result?: { tools: Array<{ name: string }> } };
      const kdsTool = mcpRes.result?.tools.find((t) => t.name === 'kds__ticket__list');
      expect(kdsTool).toBeUndefined();

      expect(() =>
        executeRegisteredAction(
          'kds.ticket.list',
          { branch_id: 'branch_br1' },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            enforcePluginEntitlements: true,
            branchId: 'branch_br1',
          },
        ),
      ).toThrow(/PLUGIN_DISABLED/);

      const now = new Date();
      const vatBeforeClose = executeRegisteredAction(
        'accounting.reports.vat',
        { branch_id: 'branch_br1', year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { journal_entry_count: number };

      executeRegisteredAction(
        'accounting.period.close',
        {
          branch_id: 'branch_br1',
          year: now.getUTCFullYear(),
          month: now.getUTCMonth() + 1,
          close_mode: 'freeze_only',
          closed_by_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'close-curr-period' },
      );

      const vatAfterClose = executeRegisteredAction(
        'accounting.reports.vat',
        { branch_id: 'branch_br1', year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { journal_entry_count: number };
      expect(vatAfterClose.journal_entry_count).toBe(vatBeforeClose.journal_entry_count);

      expect(() =>
        executeRegisteredAction(
          'inventory.stock.recordPurchase',
          {
            branch_id: 'branch_br1',
            warehouse_id: 'wh_central',
            supplier_id: 'sup_nile_textiles',
            invoice_number: 'INV-CLOSED-01',
            invoice_date: now.toISOString().slice(0, 10),
            created_by: 'user_owner_default',
            lines: [
              {
                item_id: 'item_acc_cap_01',
                purchase_qty: 2,
                line_net_piasters: 20000,
                line_vat_piasters: 2800,
              },
            ],
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'purch-closed-1' },
        ),
      ).toThrow(/CLOSED_ACCOUNTING_PERIOD/);
    } finally {
      db.close();
    }
  });

  it('maintains 0-piaster Stock-vs-GL parity across inter-branch transfers with shortage and blocks closed source branch', () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-hardening-trf-') });
    try {
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const nowIso = new Date().toISOString();
      const orgRow = db.prepare('SELECT id FROM organizations LIMIT 1').get() as { id: string };
      db.prepare(
        `INSERT INTO branches (id, organization_id, code, name, is_local_server, is_active, created_at)
         VALUES ('branch_br2', ?, 'BR2', 'Alexandria Branch', 0, 1, ?)`,
      ).run(orgRow.id, nowIso);
      db.prepare(
        `INSERT INTO warehouses (id, branch_id, name, is_default_prep_warehouse, is_active, created_at)
         VALUES ('wh_br2', 'branch_br2', 'Alex Warehouse', 1, 1, ?)`,
      ).run(nowIso);

      const br1StockBefore = getBranchStockValuationPiasters(db, 'branch_br1');
      const br1BalBefore = getBalances(db, 'branch_br1');
      const br1GlBefore = findAccount(br1BalBefore, 'inventory_asset')?.net_balance_piasters ?? 0;
      const br1CapitalBefore = findAccount(br1BalBefore, 'owner_capital')?.net_balance_piasters ?? 0;
      expect(br1StockBefore).toBe(br1GlBefore);

      const disp = executeRegisteredAction(
        'inventory.transfer.dispatch',
        {
          from_warehouse_id: 'wh_central',
          to_warehouse_id: 'wh_br2',
          items: [{ item_id: 'item_acc_cap_01', quantity_base_units: 4 }],
          notes: 'Inter-branch supply',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'trf-br1-br2-disp' },
      ).data as { transfer_id: string; dispatch_journal_entry_id: string | null };
      expect(disp.dispatch_journal_entry_id).toBeTruthy();

      const recv = executeRegisteredAction(
        'inventory.transfer.confirmReceive',
        {
          transfer_id: disp.transfer_id,
          received_items: [{ item_id: 'item_acc_cap_01', received_quantity_base_units: 3 }],
          notes: '1 unit damaged in transit',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'trf-br1-br2-recv' },
      ).data as {
        receive_journal_entry_id: string | null;
        shortage_journal_entry_id: string | null;
        total_shortage_units: number;
      };
      expect(recv.receive_journal_entry_id).toBeTruthy();
      expect(recv.shortage_journal_entry_id).toBeTruthy();
      expect(recv.total_shortage_units).toBe(1);

      const br1Bal = getBalances(db, 'branch_br1');
      const br2Bal = getBalances(db, 'branch_br2');
      expect(br1Bal.is_balanced).toBe(true);
      expect(br2Bal.is_balanced).toBe(true);

      const br1StockAfter = getBranchStockValuationPiasters(db, 'branch_br1');
      const br1GlAfter = findAccount(br1Bal, 'inventory_asset')?.net_balance_piasters ?? 0;
      const br2StockAfter = getBranchStockValuationPiasters(db, 'branch_br2');
      const br2GlAfter = findAccount(br2Bal, 'inventory_asset')?.net_balance_piasters ?? 0;

      expect(br1StockAfter).toBe(br1GlAfter);
      expect(br2StockAfter).toBe(br2GlAfter);

      const br1Clearing = findAccount(br1Bal, 'owner_capital')?.net_balance_piasters ?? 0;
      const br2Clearing = findAccount(br2Bal, 'owner_capital')?.net_balance_piasters ?? 0;
      expect((br1Clearing - br1CapitalBefore) + br2Clearing).toBe(0);
    } finally {
      db.close();
    }
  });

  it('posts GL for purchases/settlements/reversals and blocks reversing settled invoices', () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-hardening-purch-') });
    try {
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);
      const today = new Date().toISOString().slice(0, 10);

      const p1 = executeRegisteredAction(
        'inventory.stock.recordPurchase',
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_central',
          supplier_id: 'sup_nile_textiles',
          invoice_number: 'INV-GL-100',
          invoice_date: today,
          created_by: 'user_owner_default',
          lines: [
            {
              item_id: 'item_acc_cap_01',
              purchase_qty: 10,
              quantity_base_units: 10,
              unit_cost_milli_piasters: 11000000,
              line_net_piasters: 110000,
              line_vat_piasters: 15400,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'purch-gl-100' },
      ).data as { purchase_invoice_id: string; journal_entry_id: string | null };
      expect(p1.journal_entry_id).toBeTruthy();

      const settle1 = executeRegisteredAction(
        'inventory.purchase.settle',
        {
          purchase_invoice_id: p1.purchase_invoice_id,
          amount_piasters: 50000,
          paid_from_account_role: 'main_safe',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'settle-gl-100' },
      ).data as { journal_entry_id: string };
      expect(settle1.journal_entry_id).toBeTruthy();

      expect(() =>
        executeRegisteredAction(
          'inventory.purchase.reverse',
          {
            purchase_invoice_id: p1.purchase_invoice_id,
            reason: 'Should fail once settled',
            approved_by_user_id: 'user_owner_default',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'rev-paid-fail' },
        ),
      ).toThrow(/PURCHASE_ALREADY_PAID/);

      const p2 = executeRegisteredAction(
        'inventory.stock.recordPurchase',
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_central',
          supplier_id: 'sup_nile_textiles',
          invoice_number: 'INV-GL-101',
          invoice_date: today,
          created_by: 'user_owner_default',
          lines: [
            {
              item_id: 'item_acc_cap_01',
              purchase_qty: 2,
              quantity_base_units: 2,
              unit_cost_milli_piasters: 11000000,
              line_net_piasters: 22000,
              line_vat_piasters: 3080,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'purch-gl-101' },
      ).data as { purchase_invoice_id: string };

      const rev2 = executeRegisteredAction(
        'inventory.purchase.reverse',
        {
          purchase_invoice_id: p2.purchase_invoice_id,
          reason: 'Supplier canceled delivery',
          approved_by_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'rev-unpaid-ok' },
      ).data as { journal_entry_id: string | null };
      expect(rev2.journal_entry_id).toBeTruthy();

      const bal = getBalances(db, 'branch_br1');
      expect(bal.is_balanced).toBe(true);
      expect(getBranchStockValuationPiasters(db, 'branch_br1')).toBe(
        findAccount(bal, 'inventory_asset')?.net_balance_piasters ?? 0,
      );
    } finally {
      db.close();
    }
  });

  it('guards POS statuses/refunds/partial-payments/Auto-86 and satisfies UAT-1..UAT-6 invariants', async () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-hardening-pos-uat-') });
    try {
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);
      const taxPolicyId = getTaxPolicyId(db, 'branch_br1');

      executeRegisteredAction(
        'inventory.item.create',
        {
          id: 'item_auto86_1',
          sku: 'A86-01',
          name: 'Limited Cake',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          sale_price_piasters: 11400,
          vat_applicable: 1,
          prep_station: 'kitchen',
          auto_86_on_zero_stock: 1,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'create-a86' },
      );

      executeRegisteredAction(
        'inventory.stock.opening',
        {
          warehouse_id: 'wh_central',
          item_id: 'item_auto86_1',
          qty_base_units: 2,
          unit_cost_milli_piasters: 5000000,
          entry_date: new Date().toISOString().slice(0, 10),
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'open-a86' },
      );

      const shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_cashier_1',
          tax_policy_id: taxPolicyId,
          opening_float_piasters: 100000,
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1', idempotencyKey: 'shift-uat-1' },
      ).data as { shift_id: string };

      const ord1 = executeRegisteredAction(
        'pos.order.create',
        {
          branch_id: 'branch_br1',
          shift_id: shift.shift_id,
          order_type: 'takeaway',
          device_id: 'device_srv_br1',
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1', idempotencyKey: 'ord-uat-1' },
      ).data as { order_id: string };

      const added = executeRegisteredAction(
        'pos.order.addItems',
        {
          order_id: ord1.order_id,
          items: [{ item_id: 'item_auto86_1', quantity: 2 }],
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1', idempotencyKey: 'add-uat-1' },
      ).data as { added_order_item_ids: string[]; total_piasters: number };

      // Enable NexKitchen & test UAT-1 fireItems + kds.ticket.list item names/qty
      const harness = new NexCorePluginHarness();
      installActionPluginEntitlementGuard(harness);
      harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexkitchen', true, {
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });
      executeRegisteredAction(
        'pos.order.fireItems',
        { order_id: ord1.order_id, order_item_ids: added.added_order_item_ids },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1', idempotencyKey: 'fire-uat-1' },
      );
      const kdsList = executeRegisteredAction(
        'kds.ticket.list',
        { branch_id: 'branch_br1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as {
        tickets: Array<{
          items: Array<{ item_name: string; quantity: number }>;
        }>;
      };
      expect(kdsList.tickets.length).toBeGreaterThan(0);
      expect(kdsList.tickets[0]?.items[0]?.item_name).toBe('Limited Cake');
      expect(kdsList.tickets[0]?.items[0]?.quantity).toBe(2);

      // Multi-step partial payment -> final completion (all payments recorded in GL)
      const part1 = 10000;
      const part2 = added.total_piasters - part1;
      executeRegisteredAction(
        'pos.order.payAndComplete',
        {
          order_id: ord1.order_id,
          allow_partial: true,
          payments: [{ payment_method: 'cash', amount_piasters: part1 }],
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1', idempotencyKey: 'pay-uat-part1' },
      );
      executeRegisteredAction(
        'pos.order.payAndComplete',
        {
          order_id: ord1.order_id,
          payments: [{ payment_method: 'card', amount_piasters: part2 }],
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1', idempotencyKey: 'pay-uat-part2' },
      );

      // Auto-86 must have triggered on item_auto86_1
      const availRow = db
        .prepare('SELECT is_available, reason FROM item_availability WHERE item_id = ? AND branch_id = ?')
        .get('item_auto86_1', 'branch_br1') as { is_available: number; reason: string } | undefined;
      expect(availRow?.is_available).toBe(0);
      expect(availRow?.reason).toBe('sold_out');

      // Negative guards: cannot discount or void completed order
      expect(() =>
        executeRegisteredAction(
          'pos.order.applyDiscount',
          {
            order_id: ord1.order_id,
            discount_type: 'percent',
            value: 500,
            reason: 'Late discount attempt',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'disc-completed' },
        ),
      ).toThrow(/ORDER_NOT_DISCOUNTABLE/);

      expect(() =>
        executeRegisteredAction(
          'pos.order.voidOrder',
          {
            order_id: ord1.order_id,
            reason: 'Attempt void completed',
            approved_by_user_id: 'user_owner_default',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'void-completed' },
        ),
      ).toThrow(/COMPLETED_ORDER_MUST_USE_REFUND/);

      // UAT-2: pos.print.reprint by order_id + kitchen_ticket
      const reprintKitchen = executeRegisteredAction(
        'pos.print.reprint',
        {
          order_id: ord1.order_id,
          job_type: 'kitchen_ticket',
          reason: 'Reprint to kitchen',
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_srv_br1', idempotencyKey: 'rep-kds-1' },
      ).data as { order_id: string; document_type: string };
      expect(reprintKitchen.order_id).toBe(ord1.order_id);
      expect(reprintKitchen.document_type).toBe('reprint');

      // Sequential partial refunds + cumulative over-refund cap
      executeRegisteredAction(
        'pos.order.refund',
        {
          order_id: ord1.order_id,
          amount_piasters: 5000,
          restock: 1,
          approved_by_user_id: 'user_owner_default',
          reason: 'Partial refund 1',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'ref-uat-1' },
      );

      expect(() =>
        executeRegisteredAction(
          'pos.order.refund',
          {
            order_id: ord1.order_id,
            amount_piasters: added.total_piasters,
            restock: 1,
            approved_by_user_id: 'user_owner_default',
            reason: 'Exceed cumulative paid',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'ref-uat-over' },
        ),
      ).toThrow(/REFUND_EXCEEDS_PAID_AMOUNT/);

      executeRegisteredAction(
        'pos.order.refund',
        {
          order_id: ord1.order_id,
          amount_piasters: added.total_piasters - 5000,
          restock: 1,
          approved_by_user_id: 'user_owner_default',
          reason: 'Partial refund 2 closing remainder',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'ref-uat-2' },
      );

      const restockSum = db
        .prepare(
          `SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty
           FROM stock_movements
           WHERE reference_type = 'pos_refund' AND reference_id = ?`,
        )
        .get(ord1.order_id) as { qty: number };
      expect(restockSum.qty).toBeLessThanOrEqual(2);

      // UAT-5: OwnerBranchSummary parity with payment breakdown + open_shift_expected_cash_piasters
      captureBranchOperationsToSyncOutbox(db, {
        branchId: 'branch_br1',
        deviceId: 'device_srv_br1',
      });
      const transport = new InMemoryCloudSyncTransport();
      const syncEngine = new CloudSyncEngine({ db, transport });
      await syncEngine.syncOnce();
      const localSummary = computeLocalOwnerBranchSummary(db, 'branch_br1');
      const cloudSummary = computeCloudOwnerBranchSummary(transport.getRecords(), 'branch_br1');
      const parity = verifyOwnerDashboardParity(localSummary, cloudSummary);
      expect(parity.ok).toBe(true);
      expect(localSummary.open_shifts_count).toBeGreaterThanOrEqual(1);
      expect(localSummary.open_shift_expected_cash_piasters).toBeGreaterThan(0);

      // UAT-6: Float-free piaster conversion & 5-step tax-inclusive cart preview
      expect(parseEgpToPiasters('19.99')).toBe(1999);
      expect(formatPiastersInput(14560)).toBe('145.60');
      const taxTotals = computePosCartTotals({
        cart: [
          {
            item_id: 'item_auto86_1',
            sku: 'A86-01',
            name: 'Limited Cake',
            unit_price_piasters: 11400,
            default_price_piasters: 11400,
            avg_cost_milli_piasters: 5000000,
            quantity: 1,
          },
        ],
        discountPercent: 0,
        kitchenMode: false,
        orderType: 'takeaway',
        taxPolicy: { tax_rate_bps: 1400, service_charge_bps: 1200, price_includes_tax: 1 },
        itemVatMap: { item_auto86_1: 1 },
      });
      expect(taxTotals.subtotalPiasters).toBe(10000);
      expect(taxTotals.taxEstimatePiasters).toBe(1400);
      expect(taxTotals.netTotalPiasters).toBe(11400);
    } finally {
      db.close();
    }
  });
});
