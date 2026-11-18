import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface CliEnvelope<TData> {
  ok: true;
  data: TData;
}

const CLI_ENTRY = path.resolve(process.cwd(), 'packages/core/dist/cli.js');

function execCliJson<TData>(dbPath: string, argv: string[]): TData {
  const stdout = execFileSync('node', [CLI_ENTRY, ...argv, '--json'], {
    env: { ...process.env, NEXCORE_DB: dbPath },
    encoding: 'utf8',
  });
  const lines = stdout
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const lastLine = lines[lines.length - 1] ?? '{}';
  const parsed = JSON.parse(lastLine) as CliEnvelope<TData>;
  return parsed.data;
}

describe('P4-T06: Full operational day end-to-end scenario via real CLI', () => {
  it(
    'P4-T06: executes open -> mixed sales -> deposit -> tipPayout -> expense -> refund -> settleCourier -> zreport -> closeBlind via CLI matching expected_* and GL balances to exact piaster',
    { timeout: 45000 },
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p4-t06-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'full-day.sqlite');

      // Seed branch users, items, and expense category via initial DB setup
      const initDb = openDatabase({ dbPath });
      applySchemaAndSeeds(initDb);
      initDb
        .prepare(
          `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
           VALUES
             ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', 'pin_mgr', 'role_manager', 1, '2026-01-01T00:00:00Z'),
             ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', 'pin_csh', 'role_cashier', 1, '2026-01-01T00:00:00Z'),
             ('user_courier_1', 'org_default', 'branch_br1', 'Courier One', 'pin_cou', 'role_courier', 1, '2026-01-01T00:00:00Z')`,
        )
        .run();
      initDb
        .prepare(
          `INSERT INTO items (
            id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
            conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
            prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
          ) VALUES
            ('item_latte', 'LAT-01', 'Caffe Latte', 'cat_default', 'ready_item', 'piece', 'piece', 1, 1500000, 11400, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z'),
            ('item_wrap', 'WRP-01', 'Chicken Wrap', 'cat_default', 'ready_item', 'piece', 'piece', 1, 2000000, 5700, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z')`,
        )
        .run();
      initDb.close();

      // 1. CLI boot smoke check
      const pingOut = execFileSync(
        'node',
        [CLI_ENTRY, 'system.ping', '--message', 'phase4-cli-boot', '--json'],
        { env: { ...process.env, NEXCORE_DB: dbPath }, encoding: 'utf8' },
      );
      const pingParsed = JSON.parse(pingOut) as { ok: boolean };
      expect(pingParsed.ok).toBe(true);

      // 2. Opening float setup via accounting CLI: main_safe = 100000, transfer 20000 -> cash_drawer
      execCliJson(dbPath, [
        'accounting.openingBalance.set',
        '--actor-type=user',
        '--actor-id=user_owner_default',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-ob-safe',
        '--branch-id=branch_br1',
        '--account-id=acc_1020',
        '--amount-piasters=100000',
        '--as-of-date=2026-04-10',
      ]);

      execCliJson(dbPath, [
        'accounting.safe.transfer',
        '--actor-type=user',
        '--actor-id=user_owner_default',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-float-xfer',
        '--branch-id=branch_br1',
        '--from-account-role=main_safe',
        '--to-account-role=cash_drawer',
        '--amount-piasters=20000',
      ]);

      execCliJson(dbPath, [
        'accounting.expenseCategory.create',
        '--actor-type=user',
        '--actor-id=user_owner_default',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-expcat',
        '--id=expcat_e2e',
        '--name=Shift Petty Cash',
        '--account-id=acc_6010',
      ]);

      // 3. Open shift via CLI (opening float 20000 matches cash_drawer GL 20000)
      const shift = execCliJson<{ shift_id: string }>(dbPath, [
        'pos.shift.open',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-sh-open',
        '--branch-id=branch_br1',
        '--cashier-user-id=user_cashier_1',
        '--tax-policy-id=tax_policy_br1_v1',
        '--opening-float-piasters=20000',
      ]);
      const shiftId = shift.shift_id;

      // Sale 1: Cash Dine-in (item_latte 11400 -> 10000 net + 1200 service + 1568 VAT = 12768 total)
      // Paid with cash rounding step 5 -> 12770 + tip 500 = 13270 cash received
      const ordCash = execCliJson<{ order_id: string }>(dbPath, [
        'pos.order.create',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-ord-cash',
        '--branch-id=branch_br1',
        `--shift-id=${shiftId}`,
        '--order-type=dine_in',
      ]);
      execCliJson(dbPath, [
        'pos.order.addItems',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-add-cash',
        `--order-id=${ordCash.order_id}`,
        '--items=[{"item_id":"item_latte","quantity":1}]',
      ]);
      execCliJson(dbPath, [
        'pos.order.payAndComplete',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-pay-cash',
        `--order-id=${ordCash.order_id}`,
        '--payments=[{"payment_method":"cash","amount_piasters":13270}]',
        '--tip-piasters=500',
        '--apply-cash-rounding=1',
      ]);

      // Sale 2: Card Takeaway (item_wrap 5700 -> total 5700)
      const ordCard = execCliJson<{ order_id: string }>(dbPath, [
        'pos.order.create',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-ord-card',
        '--branch-id=branch_br1',
        `--shift-id=${shiftId}`,
        '--order-type=takeaway',
      ]);
      execCliJson(dbPath, [
        'pos.order.addItems',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-add-card',
        `--order-id=${ordCard.order_id}`,
        '--items=[{"item_id":"item_wrap","quantity":1}]',
      ]);
      execCliJson(dbPath, [
        'pos.order.payAndComplete',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-pay-card',
        `--order-id=${ordCard.order_id}`,
        '--payments=[{"payment_method":"card","amount_piasters":5700}]',
      ]);

      // Sale 3: Wallet Takeaway (item_wrap 5700 -> later refunded 5700 same wallet)
      const ordWallet = execCliJson<{ order_id: string }>(dbPath, [
        'pos.order.create',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-ord-wallet',
        '--branch-id=branch_br1',
        `--shift-id=${shiftId}`,
        '--order-type=takeaway',
      ]);
      execCliJson(dbPath, [
        'pos.order.addItems',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-add-wallet',
        `--order-id=${ordWallet.order_id}`,
        '--items=[{"item_id":"item_wrap","quantity":1}]',
      ]);
      execCliJson(dbPath, [
        'pos.order.payAndComplete',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-pay-wallet',
        `--order-id=${ordWallet.order_id}`,
        '--payments=[{"payment_method":"wallet","amount_piasters":5700}]',
      ]);

      // Sale 4: InstaPay Takeaway (item_wrap 5700)
      const ordInsta = execCliJson<{ order_id: string }>(dbPath, [
        'pos.order.create',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-ord-insta',
        '--branch-id=branch_br1',
        `--shift-id=${shiftId}`,
        '--order-type=takeaway',
      ]);
      execCliJson(dbPath, [
        'pos.order.addItems',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-add-insta',
        `--order-id=${ordInsta.order_id}`,
        '--items=[{"item_id":"item_wrap","quantity":1}]',
      ]);
      execCliJson(dbPath, [
        'pos.order.payAndComplete',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-pay-insta',
        `--order-id=${ordInsta.order_id}`,
        '--payments=[{"payment_method":"instapay","amount_piasters":5700}]',
      ]);

      // Sale 5: Delivery COD (item_latte 11400 -> 10000 net + 1400 VAT = 11400 COD) + assign & settle
      const ordCod = execCliJson<{ order_id: string }>(dbPath, [
        'pos.order.create',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-ord-cod',
        '--branch-id=branch_br1',
        `--shift-id=${shiftId}`,
        '--order-type=delivery',
      ]);
      execCliJson(dbPath, [
        'pos.order.addItems',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-add-cod',
        `--order-id=${ordCod.order_id}`,
        '--items=[{"item_id":"item_latte","quantity":1}]',
      ]);
      const codPaid = execCliJson<{ payment_ids: string[] }>(dbPath, [
        'pos.order.payAndComplete',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-pay-cod',
        `--order-id=${ordCod.order_id}`,
        '--payments=[{"payment_method":"cod","amount_piasters":11400}]',
      ]);
      execCliJson(dbPath, [
        'pos.delivery.assignCourier',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-assign-cod',
        `--order-id=${ordCod.order_id}`,
        '--courier-user-id=user_courier_1',
        '--delivery-status=delivered',
      ]);
      const codPayId = codPaid.payment_ids[0] ?? '';

      // 4. Deposit (5000 cash -> safe), Tip payout (500), Drawer expense (1000), Wallet refund (5700), Courier settle (11400)
      execCliJson(dbPath, [
        'pos.shift.deposit',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-deposit',
        `--shift-id=${shiftId}`,
        '--to-account-role=main_safe',
        '--amount-piasters=5000',
      ]);

      execCliJson(dbPath, [
        'pos.shift.tipPayout',
        '--actor-type=user',
        '--actor-id=user_manager_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-tipout',
        `--shift-id=${shiftId}`,
        '--paid-from-account-role=cash_drawer',
        '--payment-method=cash',
        '--amount-piasters=500',
        '--approved-by-user-id=user_manager_1',
      ]);

      execCliJson(dbPath, [
        'accounting.expense.record',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--override-by-user-id=user_manager_1',
        '--idempotency-key=e2e-expense',
        '--branch-id=branch_br1',
        `--shift-id=${shiftId}`,
        '--category-id=expcat_e2e',
        '--amount-piasters=1000',
        '--paid-from-account-role=cash_drawer',
      ]);

      execCliJson(dbPath, [
        'pos.order.refund',
        '--actor-type=user',
        '--actor-id=user_manager_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-refund-wallet',
        `--order-id=${ordWallet.order_id}`,
        '--amount-piasters=5700',
        '--restock=1',
        '--reason=Customer cancelled order',
        '--approved-by-user-id=user_manager_1',
      ]);

      execCliJson(dbPath, [
        'pos.delivery.settleCourier',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-settle-cod',
        `--shift-id=${shiftId}`,
        '--courier-user-id=user_courier_1',
        `--settlements=[{"payment_id":"${codPayId}","collected_amount_piasters":11400,"tender_method":"cod"}]`,
      ]);

      // Expected cash = 20000 + 12770 + 500 + 11400 - 5000 - 500 - 1000 = 38170
      const expectedCashExact = 38170;

      execCliJson(dbPath, [
        'pos.zreport.record',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-zrep',
        `--shift-id=${shiftId}`,
        '--report-date=2026-04-10',
        '--total-card-piasters=5700',
        '--total-wallet-piasters=0',
        '--total-instapay-piasters=5700',
        '--reference=Z-E2E-01',
      ]);

      const closedShift = execCliJson<{
        status: string;
        expected_cash_piasters: number;
        expected_card_piasters: number;
        expected_wallet_piasters: number;
        expected_instapay_piasters: number;
        variance_cash_piasters: number;
        z_report_matched: number;
      }>(dbPath, [
        'pos.shift.closeBlind',
        '--actor-type=user',
        '--actor-id=user_cashier_1',
        '--device-id=device_srv_br1',
        '--idempotency-key=e2e-close-blind',
        `--shift-id=${shiftId}`,
        `--counted-cash-piasters=${expectedCashExact}`,
        '--counted-denominations-json=[{"denomination_piasters":10000,"count":3},{"denomination_piasters":8170,"count":1}]',
      ]);

      expect(closedShift.status).toBe('closed');
      expect(closedShift.expected_cash_piasters).toBe(expectedCashExact);
      expect(closedShift.expected_card_piasters).toBe(5700);
      expect(closedShift.expected_wallet_piasters).toBe(0);
      expect(closedShift.expected_instapay_piasters).toBe(5700);
      expect(closedShift.variance_cash_piasters).toBe(0);
      expect(closedShift.z_report_matched).toBe(1);

      // 5. Outbox Reconciliation & Trial Balance GL Check via CLI
      const reconciled = execCliJson<{
        is_reconciled: boolean;
        pending_outbox_count: number;
        dead_letter_outbox_count: number;
      }>(dbPath, [
        'accounting.reconcile.outbox',
        '--actor-type=user',
        '--actor-id=user_owner_default',
        '--device-id=device_srv_br1',
        '--branch-id=branch_br1',
        `--shift-id=${shiftId}`,
      ]);
      expect(reconciled.is_reconciled).toBe(true);
      expect(reconciled.pending_outbox_count).toBe(0);
      expect(reconciled.dead_letter_outbox_count).toBe(0);

      const balances = execCliJson<{
        is_balanced: boolean;
        accounts: Array<{ system_role: string | null; net_balance_piasters: number }>;
      }>(dbPath, [
        'accounting.reports.balances',
        '--actor-type=user',
        '--actor-id=user_owner_default',
        '--device-id=device_srv_br1',
        '--branch-id=branch_br1',
      ]);
      expect(balances.is_balanced).toBe(true);

      const getRoleBalance = (role: string): number =>
        balances.accounts.find((a) => a.system_role === role)?.net_balance_piasters ?? -999999;

      // Exact 0-piaster GL vs POS expected_* parity across every single tender & clearing account
      expect(getRoleBalance('cash_drawer')).toBe(closedShift.expected_cash_piasters);
      expect(getRoleBalance('bank_card_pos')).toBe(closedShift.expected_card_piasters);
      expect(getRoleBalance('mobile_wallet')).toBe(closedShift.expected_wallet_piasters);
      expect(getRoleBalance('instapay')).toBe(closedShift.expected_instapay_piasters);
      expect(getRoleBalance('driver_custody')).toBe(0);
      expect(getRoleBalance('tips_payable')).toBe(0);
      // Net VAT output: cash (1568) + card (700) + instapay (700) + COD (1400) + wallet sale (700) - wallet refund (700) = 4368
      expect(getRoleBalance('vat_output_payable')).toBe(4368);
    },
  );
});
