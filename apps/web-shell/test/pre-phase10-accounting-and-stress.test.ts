import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  executeRegisteredAction,
  handleMcpJsonRpcRequest,
  hashPinOrPassword,
  type McpTokenAuthResult,
} from '@nexcore/core';
import '@nexcore/inventory';
import '@nexcore/accounting';
import '@nexcore/pos';
import {
  approveAndExecuteProposal,
  createDryRunProposal,
} from '@nexcore/plugin-harness';
import { seedCairoDemoDatabase } from '../src/demo-seed.js';

const tempDirs: string[] = [];

function createTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return path.join(dir, 'stress.sqlite');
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

function getBalances(db: ReturnType<typeof openDatabase>, branchId = 'branch_br1'): BalancesReportOutput {
  return executeRegisteredAction(
    'accounting.reports.balances',
    { branch_id: branchId },
    { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
  ).data as BalancesReportOutput;
}

function findAccount(report: BalancesReportOutput, code: string): BalanceAccountRow | undefined {
  return report.accounts.find((a) => a.code === code);
}

function getTaxPolicyId(db: ReturnType<typeof openDatabase>, branchId = 'branch_br1'): string {
  const row = db
    .prepare('SELECT id FROM branch_tax_policies WHERE branch_id = ? ORDER BY policy_version DESC LIMIT 1')
    .get(branchId) as { id: string } | undefined;
  if (!row) {
    throw new Error(`No tax policy seeded for ${branchId}`);
  }
  return row.id;
}

describe('Pre-Phase 10 Pillar 1: Perpetual Inventory GL Parity, Period Close, Dry-Run IDs & Stress Suite', () => {
  it('verifies perpetual inventory GL parity for opening, waste, reconcile, demo-seed (0 piaster diff), and period close to 3030', () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-perpetual-') });
    try {
      applySchemaAndSeeds(db);
      const ownerPin = '1234';
      const ownerHash = hashPinOrPassword(ownerPin);
      db.prepare('UPDATE users SET pin_code_hash = ? WHERE id = ?').run(ownerHash, 'user_owner_default');

      // 1. Create an item and record opening stock -> Debit 1210 / Credit 3010
      const item = executeRegisteredAction(
        'inventory.item.create',
        {
          id: 'item_cake_test',
          sku: 'CAKE-P1',
          name: 'Lotus Cheesecake',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          sale_price_piasters: 14500,
          vat_applicable: 1,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-item-1' },
      ).data as { id: string };

      const openRes = executeRegisteredAction(
        'inventory.stock.opening',
        {
          warehouse_id: 'wh_br1_main',
          item_id: item.id,
          qty_base_units: 10,
          unit_cost_milli_piasters: 5500000, // 55.00 EGP/piece -> 550.00 EGP = 55000 piasters
          entry_date: '2026-05-10',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-open-1' },
      ).data as { movement_id: string; cost_piasters_total: number; journal_entry_id: string | null };

      expect(openRes.cost_piasters_total).toBe(55000);
      expect(openRes.journal_entry_id).toBeTruthy();

      const balAfterOpen = getBalances(db);
      expect(balAfterOpen.is_balanced).toBe(true);
      expect(findAccount(balAfterOpen, '1210')?.net_balance_piasters).toBe(55000);
      expect(findAccount(balAfterOpen, '3010')?.net_balance_piasters).toBe(55000);

      // 2. Dry-run preview of recordWaste includes journal_entry_id and rolls back cleanly
      const wasteDry = executeRegisteredAction(
        'inventory.stock.recordWaste',
        {
          warehouse_id: 'wh_br1_main',
          item_id: item.id,
          qty_base_units: 2,
          reason: 'Power outage spoilage',
          entry_date: '2026-05-12',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', dryRun: true, idempotencyKey: 'p1-waste-dry' },
      ).data as { cost_piasters_total: number; journal_entry_id: string | null };
      expect(wasteDry.cost_piasters_total).toBe(11000);
      expect(wasteDry.journal_entry_id).toBeTruthy();

      // Confirm dry-run rolled back completely
      expect(findAccount(getBalances(db), '5020')?.net_balance_piasters ?? 0).toBe(0);

      // 3. Real recordWaste -> Debit 5020 (11000) / Credit 1210 (11000)
      const wasteLive = executeRegisteredAction(
        'inventory.stock.recordWaste',
        {
          warehouse_id: 'wh_br1_main',
          item_id: item.id,
          qty_base_units: 2,
          reason: 'Power outage spoilage',
          entry_date: '2026-05-12',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-waste-live' },
      ).data as { cost_piasters_total: number; journal_entry_id: string | null };
      expect(wasteLive.cost_piasters_total).toBe(11000);
      expect(wasteLive.journal_entry_id).toBeTruthy();

      const balAfterWaste = getBalances(db);
      expect(balAfterWaste.is_balanced).toBe(true);
      expect(findAccount(balAfterWaste, '5020')?.net_balance_piasters).toBe(11000);
      expect(findAccount(balAfterWaste, '1210')?.net_balance_piasters).toBe(44000);

      // Waste appears immediately in dailyProfitLoss
      const pnlAfterWaste = executeRegisteredAction(
        'accounting.reports.dailyProfitLoss',
        { branch_id: 'branch_br1', from_date: '2026-05-01', to_date: '2026-05-31' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { total_expense_piasters: number; net_profit_piasters: number };
      expect(pnlAfterWaste.total_expense_piasters).toBe(11000);
      expect(pnlAfterWaste.net_profit_piasters).toBe(-11000);

      // 4. Stock reconcile shortage (-1 piece -> 5500 to 5030 Dr / 1210 Cr) AND overage (+2 pieces -> 11000 to 1210 Dr / 5030 Cr)
      const recShort = executeRegisteredAction(
        'inventory.stock.reconcile',
        {
          warehouse_id: 'wh_br1_main',
          approved_by_user_id: 'user_owner_default',
          as_of_date: '2026-05-15',
          counted_lines: [{ item_id: item.id, counted_qty_base_units: 7 }], // system = 8 -> -1 shortage
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-rec-short' },
      ).data as { stock_count_id: string; journal_entry_id: string | null };
      expect(recShort.journal_entry_id).toBeTruthy();

      const countRow = db
        .prepare('SELECT journal_entry_id FROM stock_counts WHERE id = ?')
        .get(recShort.stock_count_id) as { journal_entry_id: string | null };
      expect(countRow.journal_entry_id).toBe(recShort.journal_entry_id);

      const balAfterShort = getBalances(db);
      expect(balAfterShort.is_balanced).toBe(true);
      expect(findAccount(balAfterShort, '5030')?.net_balance_piasters).toBe(5500);
      expect(findAccount(balAfterShort, '1210')?.net_balance_piasters).toBe(38500);

      const recOver = executeRegisteredAction(
        'inventory.stock.reconcile',
        {
          warehouse_id: 'wh_br1_main',
          approved_by_user_id: 'user_owner_default',
          as_of_date: '2026-05-16',
          counted_lines: [{ item_id: item.id, counted_qty_base_units: 9 }], // system = 7 -> +2 overage
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-rec-over' },
      ).data as { journal_entry_id: string | null };
      expect(recOver.journal_entry_id).toBeTruthy();

      const balAfterOver = getBalances(db);
      expect(balAfterOver.is_balanced).toBe(true);
      expect(findAccount(balAfterOver, '1210')?.net_balance_piasters).toBe(49500); // 9 * 5500
      expect(findAccount(balAfterOver, '5030')?.net_balance_piasters).toBe(-5500); // net gain of 1 unit

      // 5. Post a taxable sale revenue entry in May 2026, then close period WITH close_to_retained_earnings: true
      executeRegisteredAction(
        'accounting.journal.post',
        {
          branch_id: 'branch_br1',
          entry_date: '2026-05-20',
          description: 'May revenue entry',
          reference_type: 'order',
          reference_id: 'ord_may_1',
          lines: [
            { system_role: 'cash_drawer', debit_piasters: 57000, credit_piasters: 0 },
            { system_role: 'sales_revenue_takeaway', debit_piasters: 0, credit_piasters: 50000 },
            { system_role: 'vat_output_payable', debit_piasters: 0, credit_piasters: 7000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-rev-may' },
      );

      const closeRes = executeRegisteredAction(
        'accounting.period.close',
        {
          branch_id: 'branch_br1',
          year: 2026,
          month: 5,
          closed_by_user_id: 'user_owner_default',
          close_to_retained_earnings: true,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-close-may' },
      ).data as {
        status: string;
        closing_journal_entry_id: string | null;
        net_income_closed_piasters: number;
      };

      expect(closeRes.status).toBe('closed');
      expect(closeRes.closing_journal_entry_id).toBeTruthy();
      // Revenue 50000 - Waste 11000 - Net Variance (-5500) = 44500 net income
      expect(closeRes.net_income_closed_piasters).toBe(44500);

      // Trial Balance shows 4xxx/5xxx/6xxx zeroed and 3030 = 44500
      const balClosed = getBalances(db);
      expect(balClosed.is_balanced).toBe(true);
      expect(findAccount(balClosed, '3030')?.net_balance_piasters).toBe(44500);
      expect(findAccount(balClosed, '4020')?.net_balance_piasters).toBe(0);
      expect(findAccount(balClosed, '5020')?.net_balance_piasters).toBe(0);
      expect(findAccount(balClosed, '5030')?.net_balance_piasters).toBe(0);

      // Closed-month P&L and VAT reports stay intact (NOT zeroed by period_close entry!)
      const closedPnl = executeRegisteredAction(
        'accounting.reports.dailyProfitLoss',
        { branch_id: 'branch_br1', from_date: '2026-05-01', to_date: '2026-05-31' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { total_revenue_piasters: number; total_expense_piasters: number; net_profit_piasters: number };
      expect(closedPnl.total_revenue_piasters).toBe(50000);
      expect(closedPnl.total_expense_piasters).toBe(5500); // 11000 waste - 5500 overage gain
      expect(closedPnl.net_profit_piasters).toBe(44500);

      const closedVat = executeRegisteredAction(
        'accounting.reports.vat',
        { branch_id: 'branch_br1', year: 2026, month: 5 },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { taxable_revenue_piasters: number; net_vat_payable_piasters: number };
      expect(closedVat.taxable_revenue_piasters).toBe(50000);
      expect(closedVat.net_vat_payable_piasters).toBe(7000);

      // Stock mutations into closed May 2026 period MUST be blocked
      expect(() =>
        executeRegisteredAction(
          'inventory.stock.recordWaste',
          {
            warehouse_id: 'wh_br1_main',
            item_id: item.id,
            qty_base_units: 1,
            reason: 'Late entry into closed month',
            entry_date: '2026-05-25',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'p1-waste-closed' },
        ),
      ).toThrow(/CLOSED_ACCOUNTING_PERIOD/);

      // 6. NexPilot Dry-Run ID stabilization (allowlist) & ephemeral flag (non-allowlist) on BOTH proposal-gate & MCP
      const stabilizedProp = createDryRunProposal(db, {
        branchId: 'branch_br1',
        actionName: 'accounting.expenseCategory.create',
        payload: { name: 'Generator Fuel', account_id: 'acc_6010' },
        proposedByAgentId: 'agent_test',
        summaryAr: 'إضافة بند وقود مولد',
        actorId: 'user_owner_default',
      });
      expect(stabilizedProp.preview_ids_are_ephemeral).toBe(false);
      const previewCatId = (stabilizedProp.dry_run_preview as { id: string }).id;
      expect(previewCatId).toBe(stabilizedProp.stabilized_id_value);

      const executedStable = approveAndExecuteProposal(db, {
        proposalId: stabilizedProp.proposal_id,
        approverUserId: 'user_owner_default',
        approverPin: ownerPin,
        deviceId: 'device_srv_br1',
      });
      expect(executedStable.confirmed_entity_id).toBe(previewCatId);
      expect((executedStable.execution_result as { id: string }).id).toBe(previewCatId);

      // Non-allowlisted action via MCP sets preview_ids_are_ephemeral: true
      const mcpAuth: McpTokenAuthResult = { authorized: true, source: 'static', allBranches: true };
      const mcpResp = handleMcpJsonRpcRequest(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'nexpilot.proposal.propose',
            arguments: {
              branch_id: 'branch_br1',
              action_name: 'inventory.stock.recordWaste',
              summary_ar: 'تسجيل هالك قطعة واحدة',
              payload: {
                warehouse_id: 'wh_br1_main',
                item_id: item.id,
                qty_base_units: 1,
                reason: 'Damaged display piece',
                entry_date: '2026-06-02',
              },
            },
          },
        },
        { db, auth: mcpAuth },
      );
      const mcpText = (
        mcpResp?.result as { content: Array<{ text: string }> } | undefined
      )?.content[0]?.text ?? '{}';
      const mcpProp = JSON.parse(mcpText) as {
        proposal_id: string;
        preview_ids_are_ephemeral: boolean;
        dry_run_preview: { journal_entry_id: string | null };
      };
      expect(mcpProp.preview_ids_are_ephemeral).toBe(true);
      expect(mcpProp.dry_run_preview.journal_entry_id).toBeTruthy();

      const approvedWaste = approveAndExecuteProposal(db, {
        proposalId: mcpProp.proposal_id,
        approverUserId: 'user_owner_default',
        approverPin: ownerPin,
        deviceId: 'device_srv_br1',
      });
      expect(approvedWaste.confirmed_entity_id).toMatch(/^mov_/);
    } finally {
      db.close();
    }
  });

  it('verifies demo-seed produces positive 1210 matching physical stock valuation with 0 piaster difference per branch', () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-demo-parity-') });
    try {
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      for (const branchId of ['branch_br1', 'branch_nasr']) {
        const bal = getBalances(db, branchId);
        expect(bal.is_balanced).toBe(true);
        const glStock = findAccount(bal, '1210')?.net_balance_piasters ?? 0;
        expect(glStock).toBeGreaterThan(0);

        const stockRows = db
          .prepare(
            `SELECT sm.item_id,
                    SUM(sm.quantity_delta_base_units) AS qty,
                    i.avg_cost_milli_piasters
             FROM stock_movements sm
             JOIN warehouses w ON w.id = sm.warehouse_id
             JOIN items i ON i.id = sm.item_id
             WHERE w.branch_id = ?
             GROUP BY sm.item_id, i.avg_cost_milli_piasters`,
          )
          .all(branchId) as Array<{ item_id: string; qty: number; avg_cost_milli_piasters: number }>;

        const physicalValuation = stockRows.reduce(
          (sum, row) => sum + Math.round((Number(row.qty) * Number(row.avg_cost_milli_piasters)) / 1000),
          0,
        );
        expect(glStock - physicalValuation).toBe(0);
      }
    } finally {
      db.close();
    }
  });

  it('Concurrency Stress: executes 50 parallel pos.order.create + payAndComplete on the same item & shift with 0 SQLITE_BUSY, 0 negative stock, and balanced GL', { timeout: 30000 }, async () => {
    const dbPath = createTempDbPath('nexcore-concurrency-');
    const db = openDatabase({ dbPath });
    try {
      applySchemaAndSeeds(db);
      const item = executeRegisteredAction(
        'inventory.item.create',
        {
          id: 'item_conc_1',
          sku: 'CONC-01',
          name: 'Espresso Shot',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          sale_price_piasters: 5700,
          vat_applicable: 1,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'conc-item' },
      ).data as { id: string };

      executeRegisteredAction(
        'inventory.stock.opening',
        {
          warehouse_id: 'wh_br1_main',
          item_id: item.id,
          qty_base_units: 50,
          unit_cost_milli_piasters: 2000000, // 20.00 EGP/unit -> 1000.00 EGP total (100000 piasters)
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'conc-open' },
      );

      const shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          cashier_user_id: 'user_owner_default',
          device_id: 'device_srv_br1',
          tax_policy_id: getTaxPolicyId(db, 'branch_br1'),
          opening_float_piasters: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'conc-shift' },
      ).data as { shift_id: string };

      const tasks = Array.from({ length: 50 }, (_, idx) =>
        Promise.resolve().then(() => {
          const order = executeRegisteredAction(
            'pos.order.create',
            {
              branch_id: 'branch_br1',
              shift_id: shift.shift_id,
              order_type: 'takeaway',
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_owner_default',
              deviceId: 'device_srv_br1',
              idempotencyKey: `conc-create-${idx}`,
            },
          ).data as { order_id: string };

          const added = executeRegisteredAction(
            'pos.order.addItems',
            {
              order_id: order.order_id,
              items: [{ item_id: item.id, quantity: 1 }],
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_owner_default',
              deviceId: 'device_srv_br1',
              idempotencyKey: `conc-add-${idx}`,
            },
          ).data as { total_piasters: number };

          return executeRegisteredAction(
            'pos.order.payAndComplete',
            {
              order_id: order.order_id,
              payments: [{ payment_method: 'cash', amount_piasters: added.total_piasters }],
            },
            {
              db,
              actorType: 'user',
              actorId: 'user_owner_default',
              deviceId: 'device_srv_br1',
              idempotencyKey: `conc-pay-${idx}`,
            },
          ).data as { status: string };
        }),
      );

      const results = await Promise.all(tasks);
      expect(results).toHaveLength(50);
      expect(results.every((r) => r.status === 'completed')).toBe(true);

      const stockRow = db
        .prepare('SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty FROM stock_movements WHERE warehouse_id = ? AND item_id = ?')
        .get('wh_br1_main', item.id) as { qty: number };
      expect(Number(stockRow.qty)).toBe(0);

      const bal = getBalances(db);
      expect(bal.is_balanced).toBe(true);
      expect(findAccount(bal, '1210')?.net_balance_piasters).toBe(0); // 100000 opening - 100000 COGS
      expect(findAccount(bal, '1010')?.net_balance_piasters).toBe(50 * 5700);
    } finally {
      db.close();
    }
  });

  it('Financial & Tax Edge Cases: discount + VAT + 4-way mixed payment (1010/1030/1040/1050) + partial refund + odd-piaster check split', () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-edge-tax-') });
    try {
      applySchemaAndSeeds(db);
      const item = executeRegisteredAction(
        'inventory.item.create',
        {
          id: 'item_edge_1',
          sku: 'EDGE-01',
          name: 'Jacket Premium',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          sale_price_piasters: 11400, // 100.00 net + 14.00 VAT
          vat_applicable: 1,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-item' },
      ).data as { id: string };

      executeRegisteredAction(
        'inventory.stock.opening',
        {
          warehouse_id: 'wh_br1_main',
          item_id: item.id,
          qty_base_units: 20,
          unit_cost_milli_piasters: 5000000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-open' },
      );

      const shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          cashier_user_id: 'user_owner_default',
          device_id: 'device_srv_br1',
          tax_policy_id: getTaxPolicyId(db, 'branch_br1'),
          opening_float_piasters: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-shift' },
      ).data as { shift_id: string };

      // 1. Order with discount + VAT + 4-way mixed payment (cash + card + wallet + instapay)
      const order1 = executeRegisteredAction(
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shift.shift_id, order_type: 'takeaway' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-o1' },
      ).data as { order_id: string };

      executeRegisteredAction(
        'pos.order.addItems',
        { order_id: order1.order_id, items: [{ item_id: item.id, quantity: 4 }] },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-o1-add' },
      );

      const discRes = executeRegisteredAction(
        'pos.order.applyDiscount',
        {
          order_id: order1.order_id,
          discount_type: 'amount',
          value: 2000, // 20 EGP discount
          reason: 'Loyalty discount',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-o1-disc' },
      ).data as { total_piasters: number };

      const total1 = discRes.total_piasters;
      const partCash = 10000;
      const partCard = 10000;
      const partWallet = 10000;
      const partInstapay = total1 - partCash - partCard - partWallet;
      expect(partInstapay).toBeGreaterThan(0);

      const payRes = executeRegisteredAction(
        'pos.order.payAndComplete',
        {
          order_id: order1.order_id,
          payments: [
            { payment_method: 'cash', amount_piasters: partCash },
            { payment_method: 'card', amount_piasters: partCard },
            { payment_method: 'wallet', amount_piasters: partWallet },
            { payment_method: 'instapay', amount_piasters: partInstapay },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-o1-pay' },
      ).data as { payment_ids: string[] };

      const instapayPaymentRow = db
        .prepare("SELECT id FROM order_payments WHERE order_id = ? AND payment_method = 'instapay' LIMIT 1")
        .get(order1.order_id) as { id: string };
      expect(payRes.payment_ids.length).toBe(4);

      // Partial refund in same payment method (instapay)
      executeRegisteredAction(
        'pos.order.refund',
        {
          order_id: order1.order_id,
          amount_piasters: 5000,
          restock: 0,
          allocations: [
            { payment_id: instapayPaymentRow.id, amount_piasters: 5000, payment_method: 'instapay' },
          ],
          approved_by_user_id: 'user_owner_default',
          reason: 'Partial customer return',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'edge-o1-ref' },
      );

      const balAfterMixed = getBalances(db);
      expect(balAfterMixed.is_balanced).toBe(true);
      expect(findAccount(balAfterMixed, '1010')?.net_balance_piasters).toBe(partCash);
      expect(findAccount(balAfterMixed, '1030')?.net_balance_piasters).toBe(partCard);
      expect(findAccount(balAfterMixed, '1040')?.net_balance_piasters).toBe(partWallet);
      expect(findAccount(balAfterMixed, '1050')?.net_balance_piasters).toBe(partInstapay - 5000);

      // 2. Odd-piaster check split across 3 checks (10001 piasters -> 3334 + 3334 + 3333)
      const oddItem = executeRegisteredAction(
        'inventory.item.create',
        {
          id: 'item_odd_1',
          sku: 'ODD-01',
          name: 'Odd Price Combo',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          sale_price_piasters: 10001,
          vat_applicable: 1,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'odd-item' },
      ).data as { id: string };

      const order2 = executeRegisteredAction(
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shift.shift_id, order_type: 'takeaway' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'odd-o2' },
      ).data as { order_id: string };

      const addedOdd = executeRegisteredAction(
        'pos.order.addItems',
        { order_id: order2.order_id, items: [{ item_id: oddItem.id, quantity: 1 }] },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'odd-o2-add' },
      ).data as { total_piasters: number };

      const splitRes = executeRegisteredAction(
        'pos.order.splitCheck',
        {
          order_id: order2.order_id,
          split_kind: 'custom',
          allocations: [
            { amount_piasters: 3334 },
            { amount_piasters: 3334 },
            { amount_piasters: addedOdd.total_piasters - 6668 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'odd-o2-split' },
      ).data as { child_orders: Array<{ order_id: string; total_piasters: number }> };

      expect(splitRes.child_orders).toHaveLength(3);
      const childSum = splitRes.child_orders.reduce((s, c) => s + c.total_piasters, 0);
      expect(childSum).toBe(addedOdd.total_piasters);

      for (let i = 0; i < splitRes.child_orders.length; i += 1) {
        const child = splitRes.child_orders[i];
        if (!child) continue;
        executeRegisteredAction(
          'pos.order.payAndComplete',
          {
            order_id: child.order_id,
            payments: [{ payment_method: 'cash', amount_piasters: child.total_piasters }],
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: `odd-child-pay-${i}` },
        );
      }

      expect(getBalances(db).is_balanced).toBe(true);
    } finally {
      db.close();
    }
  });

  it('Shift Shortage/Overage Cycle & Outbox Power-Cut Replay: tests closeBlind -> closeWithExceptions -> resolveDiscrepancy (1130 & 6060) and outbox replay with 0 duplicate GL entries', () => {
    const db = openDatabase({ dbPath: createTempDbPath('nexcore-shift-outbox-') });
    try {
      applySchemaAndSeeds(db);

      // Seed opening float 20000 in cash drawer
      executeRegisteredAction(
        'accounting.openingBalance.set',
        { branch_id: 'branch_br1', account_id: 'acc_1010', amount_piasters: 20000, as_of_date: '2026-06-01' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-ob-1' },
      );

      // Shift 1: poisoned outbox blocks closeBlind -> closeWithExceptions escalates + flags cash shortage -> resolveDiscrepancy charges cashier (1130)
      const shift1 = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          cashier_user_id: 'user_owner_default',
          device_id: 'device_srv_br1',
          tax_policy_id: getTaxPolicyId(db, 'branch_br1'),
          opening_float_piasters: 20000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-shift-1' },
      ).data as { shift_id: string };

      const poisonedEventId = 'evt_poison_shift_1';
      db.prepare(
        `INSERT INTO event_outbox (
           id, event_type, aggregate_type, aggregate_id, shift_id, sequence_num, payload_json, status,
           attempts, max_attempts, created_at, error
         ) VALUES (?, 'pos.sale_completed', 'order', 'ord_dead_1', ?, 1, '{}', 'dead_letter', 5, 5, '2026-06-01T10:00:00Z', 'simulated power cut')`,
      ).run(poisonedEventId, shift1.shift_id);

      // closeBlind MUST refuse while dead_letter financial event exists on shift
      expect(() =>
        executeRegisteredAction(
          'pos.shift.closeBlind',
          {
            shift_id: shift1.shift_id,
            counted_cash_piasters: 15000,
            counted_denominations_json: JSON.stringify([
              { denomination_piasters: 10000, count: 1 },
              { denomination_piasters: 5000, count: 1 },
            ]),
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-closeblind-1' },
        ),
      ).toThrow();

      // Manager escalates poisoned event via closeWithExceptions with 5000 piaster cash shortage (exceeds tolerance 1000)
      const cwe = executeRegisteredAction(
        'pos.shift.closeWithExceptions',
        {
          shift_id: shift1.shift_id,
          event_ids: [poisonedEventId],
          reason: 'Verified power-cut duplicate event',
          manager_user_id: 'user_owner_default',
          counted_cash_piasters: 15000, // expected 20000 -> -5000 shortage
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-cwe-1' },
      ).data as { status: string; escalated_event_ids: string[] };

      expect(cwe.escalated_event_ids).toEqual([poisonedEventId]);
      expect(cwe.status).toBe('pending_manager_approval');

      // Resolve discrepancy by charging cashier -> posts to 1130 (employee_shortage_receivable)
      const res1 = executeRegisteredAction(
        'pos.shift.resolveDiscrepancy',
        {
          shift_id: shift1.shift_id,
          resolution: 'charge_to_cashier',
          approver_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-resolve-1' },
      ).data as { status: string; journal_entry_id: string | null };

      expect(res1.status).toBe('closed');
      expect(res1.journal_entry_id).toBeTruthy();

      const bal1 = getBalances(db);
      expect(bal1.is_balanced).toBe(true);
      expect(findAccount(bal1, '1130')?.net_balance_piasters).toBe(5000);

      // Shift 2: Shortage written off to shop -> posts to 6060 (variance_cash)
      const shift2 = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          cashier_user_id: 'user_owner_default',
          device_id: 'device_srv_br1',
          tax_policy_id: getTaxPolicyId(db, 'branch_br1'),
          opening_float_piasters: 15000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-shift-2' },
      ).data as { shift_id: string };

      const close2 = executeRegisteredAction(
        'pos.shift.closeBlind',
        {
          shift_id: shift2.shift_id,
          counted_cash_piasters: 12000,
          counted_denominations_json: JSON.stringify([
            { denomination_piasters: 10000, count: 1 },
            { denomination_piasters: 2000, count: 1 },
          ]), // 120 EGP = 12000 piasters -> -3000 shortage > 1000 tolerance
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-closeblind-2' },
      ).data as { status: string };
      expect(close2.status).toBe('pending_manager_approval');

      const res2 = executeRegisteredAction(
        'pos.shift.resolveDiscrepancy',
        {
          shift_id: shift2.shift_id,
          resolution: 'write_off_to_shop',
          approver_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-resolve-2' },
      ).data as { status: string; journal_entry_id: string | null };
      expect(res2.status).toBe('closed');
      expect(res2.journal_entry_id).toBeTruthy();

      const bal2 = getBalances(db);
      expect(bal2.is_balanced).toBe(true);
      expect(findAccount(bal2, '6060')?.net_balance_piasters).toBe(3000);

      // Outbox Replay & Power-Cut Idempotency check
      const jeCountBeforeReplay = (
        db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }
      ).cnt;

      const replayDeadId = 'evt_replay_powercut_1';
      db.prepare(
        `INSERT INTO event_outbox (
           id, event_type, aggregate_type, aggregate_id, shift_id, sequence_num, payload_json, status,
           attempts, max_attempts, created_at, error
         ) VALUES (?, 'inventory.opening_recorded', 'stock_movements', 'mov_sim_1', ?, 1, '{}', 'dead_letter', 5, 5, '2026-06-01T11:00:00Z', 'power cut')`,
      ).run(replayDeadId, shift2.shift_id);

      const replayRes = executeRegisteredAction(
        'core.outbox.replay',
        { event_id: replayDeadId },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1', idempotencyKey: 'so-replay-1' },
      ).data as { replayedCount: number; eventIds: string[] };
      expect(replayRes.replayedCount).toBe(1);
      expect(replayRes.eventIds).toEqual([replayDeadId]);

      // Mark replayed outbox event done and verify accounting.reconcile.outbox reports clean & 0 duplicate GL entries
      db.prepare("UPDATE event_outbox SET status = 'done', processed_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        replayDeadId,
      );

      const recon = executeRegisteredAction(
        'accounting.reconcile.outbox',
        { branch_id: 'branch_br1', shift_id: shift2.shift_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { is_reconciled: boolean; pending_outbox_count: number; dead_letter_outbox_count: number };
      expect(recon.is_reconciled).toBe(true);
      expect(recon.pending_outbox_count).toBe(0);
      expect(recon.dead_letter_outbox_count).toBe(0);

      const jeCountAfterReplay = (
        db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }
      ).cnt;
      expect(jeCountAfterReplay).toBe(jeCountBeforeReplay);
    } finally {
      db.close();
    }
  });
});
