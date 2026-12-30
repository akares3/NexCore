import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildMultiSheetXlsxBuffer,
  executeRegisteredAction,
  handleMcpJsonRpcRequest,
  hashPinOrPassword,
  listRegisteredActions,
  type McpTokenAuthResult,
} from '@nexcore/core';
import {
  ALL_TRIGGER_NAMES,
  REQUIRED_ACCOUNT_SYSTEM_ROLES,
  V27_SCHEMA_VERSION,
  applyV27Phase14Migrations,
  openDatabase,
} from '@nexcore/database';
import type {
  BackofficeExpenseRecordOutput,
  FixedAssetRecordOutput,
  PartyStatementOutput,
  PaymentEntryRecordOutput,
  SupplierBillRecordOutput,
} from '@nexcore/accounting';
import {
  NexCorePluginHarness,
  approveAndExecuteProposal,
  computeOperationalDate,
  createDryRunProposal,
  rejectProposal,
  type AgingReportOutput,
  type CustodyRevenueSourceOutput,
  type CustodySettlementOutput,
  type CustodySummaryOutput,
  type CustodyTransactionOutput,
  type CustodyWalletOutput,
} from '@nexcore/plugin-harness';
import { seedFreshCompanyDatabase } from '../src/demo-seed.js';
import { startWebShellServer, type RunningWebShellServer } from '../src/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../..');

const tempDirs: string[] = [];
const openDbs: DatabaseSync[] = [];
const activeServers: RunningWebShellServer[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return path.join(dir, 'nexcore.sqlite');
}

function setupFreshBranchWithOwner(prefix: string, ownerPin = '1234'): {
  db: DatabaseSync;
  dbPath: string;
  actorId: string;
  deviceId: string;
  branchId: string;
} {
  const dbPath = createTempDbPath(prefix);
  const db = openDatabase({ dbPath });
  openDbs.push(db);
  seedFreshCompanyDatabase(db, {
    organizationName: 'شركة الاختبار العامة',
    branchName: 'الفرع الرئيسي',
    ownerPin,
  });

  // Add a standard fiscal year covering test dates (2026) and ensure open periods
  const nowYear = new Date().getUTCFullYear();
  for (const yr of [2026, nowYear]) {
    const existingFy = db.prepare('SELECT id FROM fiscal_years WHERE name = ?').get(`FY-${yr}`);
    if (!existingFy) {
      db.prepare(
        `INSERT OR IGNORE INTO fiscal_years (id, name, year_start_date, year_end_date, is_short_year, status, is_default, created_at)
         VALUES (?, ?, ?, ?, 0, 'open', 0, ?)`,
      ).run(`fy_${yr}`, `FY-${yr}`, `${yr}-01-01`, `${yr}-12-31`, '2026-01-01T00:00:00Z');
    }
  }

  return {
    db,
    dbPath,
    actorId: 'user_owner_default',
    deviceId: 'device_srv_br1',
    branchId: 'branch_br1',
  };
}

function insertGenericSupplier(db: DatabaseSync, id: string, _code: string, name: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO suppliers (id, name, phone, tax_id, payment_terms, is_active, created_at)
     VALUES (?, ?, '01000000000', NULL, NULL, 1, '2026-01-01T00:00:00Z')`,
  ).run(id, name);
}

function sumTrialBalanceVariance(db: DatabaseSync): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(debit_piasters), 0) AS d, COALESCE(SUM(credit_piasters), 0) AS c
       FROM journal_lines`,
    )
    .get() as { d: number; c: number };
  return Number(row.d) - Number(row.c);
}

async function loginAsOwner(baseUrl: string, pin = '1234'): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: 'user_owner_default', pin_code: pin }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie');
  expect(setCookie).toBeTruthy();
  return (setCookie ?? '').split(';')[0] ?? '';
}

describe('Phase 14 — NexCustody, Non-POS NexBooks, Manual Plugin Mode & Shadow Month', () => {
  it('P14-T01: applies v2.7 additive migration cleanly, preserves all 61 base tables / 16 triggers / 35 roles, and seeds fixed asset + owner financing COA', () => {
    const { db } = setupFreshBranchWithOwner('nexcore-p14-t01-');

    // Re-running v2.7 migration is 100% idempotent
    applyV27Phase14Migrations(db);

    const verRow = db.prepare('PRAGMA user_version;').get() as { user_version: number };
    expect(verRow.user_version).toBe(V27_SCHEMA_VERSION);
    expect(V27_SCHEMA_VERSION).toBe(4);

    // Verify all 16 original baseline triggers exist unchanged
    const triggerRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all() as Array<{ name: string }>;
    const triggerSet = new Set(triggerRows.map((t) => t.name));
    for (const trig of ALL_TRIGGER_NAMES) {
      expect(triggerSet.has(trig)).toBe(true);
    }

    // Verify 7 roles & 66+ permissions & all 35 original required account roles intact
    const roleCnt = (db.prepare('SELECT COUNT(*) AS c FROM roles').get() as { c: number }).c;
    const permCnt = (db.prepare('SELECT COUNT(*) AS c FROM permissions').get() as { c: number }).c;
    expect(roleCnt).toBeGreaterThanOrEqual(7);
    expect(permCnt).toBeGreaterThanOrEqual(66);

    for (const role of REQUIRED_ACCOUNT_SYSTEM_ROLES) {
      const acc = db.prepare('SELECT id FROM accounts WHERE system_role = ? AND is_active = 1').get(role);
      expect(acc).toBeDefined();
    }

    // Verify additive v2.7 tables & COA seeds
    for (const tbl of [
      'backoffice_expenses',
      'supplier_bills',
      'supplier_bill_lines',
      'supplier_bill_payment_allocations',
      'fixed_assets',
      'custody_wallets',
      'custody_revenue_sources',
      'custody_transactions',
    ]) {
      const exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tbl);
      expect(exists).toBeDefined();
    }

    for (const code of ['1500', '1510', '1520', '1530', '1540', '1150', '2050', '4070']) {
      const acc = db.prepare('SELECT id FROM accounts WHERE code = ?').get(code);
      expect(acc).toBeDefined();
    }

    // Verify all 9 builtin plugins start enabled under Manual Mode on fresh seed
    const harness = new NexCorePluginHarness();
    const plugins = harness.listPlugins(db, 'branch_br1').filter((p) => p.manifest.availability === 'builtin');
    expect(plugins).toHaveLength(9);
    for (const p of plugins) {
      expect(p.is_enabled).toBe(true);
    }
  });

  it('P14-T02: records shift-free Back-Office Expenses from arbitrary cash/bank/custody accounts with balanced GL and reversal-only cancellation', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t02-');
    // Confirm ZERO shifts open
    const shiftCount = (db.prepare('SELECT COUNT(*) AS c FROM shifts').get() as { c: number }).c;
    expect(shiftCount).toBe(0);

    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };

    const created = executeRegisteredAction(
      'accounting.backofficeExpense.create',
      {
        branch_id: branchId,
        expense_date: '2026-10-15',
        expense_account_id: 'acc_6010',
        paid_from_account_id: 'acc_1020',
        amount_piasters: 150000,
        payment_method: 'cash',
        ref_no: 'V-101',
        category_label: 'مصاريف تشغيل',
        notes: 'صيانة وتجهيز بدون وردية كاشير',
        save_as_draft: false,
      },
      { ...ctx, idempotencyKey: 'p14_t02_bo_1' },
    ).data as BackofficeExpenseRecordOutput;

    expect(created.docstatus).toBe(1);
    expect(created.journal_entry_id).toBeTruthy();
    expect(created.amount_piasters).toBe(150000);
    expect(sumTrialBalanceVariance(db)).toBe(0);

    const listed = executeRegisteredAction(
      'accounting.backofficeExpense.list',
      { branch_id: branchId },
      { ...ctx, idempotencyKey: 'p14_t02_list' },
    ).data as { backoffice_expenses: BackofficeExpenseRecordOutput[] };
    expect(listed.backoffice_expenses).toHaveLength(1);

    // Cancel via reversal only (original row remains preserved in docstatus = 2)
    const cancelled = executeRegisteredAction(
      'accounting.backofficeExpense.cancel',
      { backoffice_expense_id: created.backoffice_expense_id, cancel_reason: 'خطأ إدخال' },
      { ...ctx, idempotencyKey: 'p14_t02_cancel' },
    ).data as BackofficeExpenseRecordOutput;
    expect(cancelled.docstatus).toBe(2);
    expect(cancelled.reversal_journal_entry_id).toBeTruthy();
    expect(sumTrialBalanceVariance(db)).toBe(0);

    // Still present in DB (never deleted)
    const rowCount = (db.prepare('SELECT COUNT(*) AS c FROM backoffice_expenses').get() as { c: number }).c;
    expect(rowCount).toBe(1);
  });

  it('P14-T03: supports any child cash/bank/custody COA account in Safe Transfers and Supplier Payment Entries', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t03-');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };

    // Create two custom cash/custody COA child accounts via accounting.account.create
    const safeB = executeRegisteredAction(
      'accounting.account.create',
      { code: '1091', name: 'حساب بنكي تجاري', parent_account_id: 'acc_grp_1001', is_group: 0 },
      { ...ctx, idempotencyKey: 'p14_t03_acc_b' },
    ).data as { account_id: string };
    const custodyA = executeRegisteredAction(
      'accounting.account.create',
      { code: '1191', name: 'عهدة فرعية مخصصة', parent_account_id: 'acc_grp_1100', is_group: 0 },
      { ...ctx, idempotencyKey: 'p14_t03_acc_c' },
    ).data as { account_id: string };

    // Safe transfer using explicit from_account_id / to_account_id
    executeRegisteredAction(
      'accounting.safe.transfer',
      {
        branch_id: branchId,
        from_account_id: safeB.account_id,
        to_account_id: custodyA.account_id,
        amount_piasters: 250000,
        entry_date: '2026-10-12',
        description: 'تغذية من البنك التجاري للعهدة',
      },
      { ...ctx, idempotencyKey: 'p14_t03_xfer' },
    );

    const custDebit = (
      db
        .prepare('SELECT COALESCE(SUM(debit_piasters), 0) AS d FROM journal_lines WHERE account_id = ?')
        .get(custodyA.account_id) as { d: number }
    ).d;
    expect(custDebit).toBe(250000);

    // Supplier payment from custodyA (via paid_account_id)
    insertGenericSupplier(db, 'sup_t03', 'SUP-T03', 'مورد خدمات عام');
    const pe = executeRegisteredAction(
      'accounting.paymentEntry.create',
      {
        branch_id: branchId,
        payment_type: 'pay',
        party_type: 'supplier',
        party_id: 'sup_t03',
        payment_account_role: 'main_safe',
        paid_account_id: custodyA.account_id,
        paid_amount_piasters: 100000,
        posting_date: '2026-10-13',
        save_as_draft: false,
      },
      { ...ctx, idempotencyKey: 'p14_t03_pe' },
    ).data as PaymentEntryRecordOutput;
    expect(pe.docstatus).toBe(1);
    expect(pe.paid_amount_piasters).toBe(100000);
    expect(sumTrialBalanceVariance(db)).toBe(0);
  });

  it('P14-T04: posts non-stock Supplier Bills (service expenses + fixed assets) reconciled against AP Aging, Party Statement, and Fixed Assets register', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t04-');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };
    insertGenericSupplier(db, 'sup_t04', 'SUP-T04', 'شركة المقاولات والتجهيز');

    const bill = executeRegisteredAction(
      'accounting.supplierBill.create',
      {
        branch_id: branchId,
        supplier_id: 'sup_t04',
        supplier_invoice_no: 'INV-881',
        bill_date: '2026-10-05',
        due_date: '2026-11-05',
        save_as_draft: false,
        lines: [
          {
            line_kind: 'service_expense',
            target_account_id: 'acc_6010',
            description: 'أعمال تجهيز كهربائية',
            quantity: 1,
            unit_price_piasters: 500000,
            line_vat_piasters: 0,
          },
          {
            line_kind: 'fixed_asset',
            target_account_id: 'acc_1510',
            asset_name: 'مظلة إنشائية',
            description: 'توريد وتركيب مظلة',
            quantity: 1,
            unit_price_piasters: 36000000,
            line_vat_piasters: 0,
          },
        ],
      },
      { ...ctx, idempotencyKey: 'p14_t04_bill_1' },
    ).data as SupplierBillRecordOutput;

    expect(bill.total_piasters).toBe(36500000);
    expect(bill.remaining_piasters).toBe(36500000);
    expect(sumTrialBalanceVariance(db)).toBe(0);

    // Duplicate invoice guard for same supplier
    expect(() => {
      executeRegisteredAction(
        'accounting.supplierBill.create',
        {
          branch_id: branchId,
          supplier_id: 'sup_t04',
          supplier_invoice_no: 'INV-881',
          bill_date: '2026-10-06',
          save_as_draft: false,
          lines: [
            {
              line_kind: 'service_expense',
              target_account_id: 'acc_6010',
              description: 'مكررة',
              quantity: 1,
              unit_price_piasters: 10000,
              line_vat_piasters: 0,
            },
          ],
        },
        { ...ctx, idempotencyKey: 'p14_t04_dup' },
      );
    }).toThrow();

    // Fixed asset automatically registered
    const assets = executeRegisteredAction(
      'accounting.fixedAsset.list',
      { branch_id: branchId },
      { ...ctx, idempotencyKey: 'p14_t04_fa_list' },
    ).data as { fixed_assets: FixedAssetRecordOutput[]; total_active_cost_piasters: number };
    expect(assets.fixed_assets).toHaveLength(1);
    expect(assets.total_active_cost_piasters).toBe(36000000);

    // Allocate payment against bill
    executeRegisteredAction(
      'accounting.paymentEntry.create',
      {
        branch_id: branchId,
        payment_type: 'pay',
        party_type: 'supplier',
        party_id: 'sup_t04',
        payment_account_role: 'main_safe',
        paid_amount_piasters: 6500000,
        posting_date: '2026-10-10',
        save_as_draft: false,
        bill_allocations: [{ supplier_bill_id: bill.supplier_bill_id, allocated_piasters: 6500000 }],
      },
      { ...ctx, idempotencyKey: 'p14_t04_pe' },
    );

    const stmt = executeRegisteredAction(
      'accounting.party.statement',
      { party_type: 'supplier', party_id: 'sup_t04', branch_id: branchId },
      { ...ctx, idempotencyKey: 'p14_t04_stmt' },
    ).data as PartyStatementOutput;
    expect(stmt.closing_balance_piasters).toBe(30000000);
    expect(stmt.gl_reconciliation.variance_piasters).toBe(0);

    const aging = executeRegisteredAction(
      'reports.builtin.aging',
      { party_type: 'supplier', branch_id: branchId, as_of_date: '2026-10-31' },
      { ...ctx, idempotencyKey: 'p14_t04_aging' },
    ).data as AgingReportOutput;
    expect(aging.gl_reconciliation.ap_variance_piasters).toBe(0);
    expect(aging.gl_reconciliation.ok).toBe(true);
    expect(aging.total_outstanding_piasters).toBe(30000000);
  });

  it('P14-T05: manages NexCustody wallets, auto-COA hierarchy, allow_negative lock, and inter-wallet transfers', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t05-');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };

    const safeCreated = executeRegisteredAction(
      'custody.wallet.create',
      {
        branch_id: branchId,
        name: 'خزينة التشغيل',
        wallet_kind: 'main_safe',
        allow_negative: false,
      },
      { ...ctx, idempotencyKey: 'p14_t05_w1' },
    ).data as CustodyWalletOutput;
    executeRegisteredAction(
      'accounting.openingBalance.set',
      {
        branch_id: branchId,
        account_id: safeCreated.account_id,
        contra_equity_account_id: 'acc_3010',
        amount_piasters: 500000,
        as_of_date: '2026-10-01',
        owner_pin: '1234',
      },
      { ...ctx, idempotencyKey: 'p14_t05_w1_ob' },
    );
    const walletsNow = executeRegisteredAction(
      'custody.wallet.list',
      { branch_id: branchId },
      { ...ctx, idempotencyKey: 'p14_t05_w1_get' },
    ).data as { wallets: CustodyWalletOutput[] };
    const safe = walletsNow.wallets.find((w) => w.wallet_id === safeCreated.wallet_id)!;
    expect(safe.account_code.startsWith('10')).toBe(true);
    expect(safe.balance_piasters).toBe(500000);

    const personal = executeRegisteredAction(
      'custody.wallet.create',
      {
        branch_id: branchId,
        name: 'عهدة مسؤول العمليات',
        wallet_kind: 'personal_custody',
        holder_name: 'موظف مسؤول',
        allow_negative: true,
      },
      { ...ctx, idempotencyKey: 'p14_t05_w2' },
    ).data as CustodyWalletOutput;
    expect(personal.account_code.startsWith('11')).toBe(true);

    // Locked wallet rejects overdraw transfer
    expect(() => {
      executeRegisteredAction(
        'custody.transfer.record',
        {
          branch_id: branchId,
          from_wallet_id: safe.wallet_id,
          to_wallet_id: personal.wallet_id,
          amount_piasters: 700000,
          operational_date: '2026-10-05',
        },
        { ...ctx, idempotencyKey: 'p14_t05_overdraw' },
      );
    }).toThrow(/INSUFFICIENT_CUSTODY_BALANCE/);

    // Valid transfer updates both wallets + trial balance = 0
    executeRegisteredAction(
      'custody.transfer.record',
      {
        branch_id: branchId,
        from_wallet_id: safe.wallet_id,
        to_wallet_id: personal.wallet_id,
        amount_piasters: 200000,
        operational_date: '2026-10-05',
      },
      { ...ctx, idempotencyKey: 'p14_t05_xfer_ok' },
    );

    const listRes = executeRegisteredAction(
      'custody.wallet.list',
      { branch_id: branchId },
      { ...ctx, idempotencyKey: 'p14_t05_list' },
    ).data as { wallets: CustodyWalletOutput[] };
    const safeAfter = listRes.wallets.find((w) => w.wallet_id === safe.wallet_id)!;
    const persAfter = listRes.wallets.find((w) => w.wallet_id === personal.wallet_id)!;
    expect(safeAfter.balance_piasters).toBe(300000);
    expect(persAfter.balance_piasters).toBe(200000);
    expect(sumTrialBalanceVariance(db)).toBe(0);
  });

  it('P14-T06: handles all 4 custody spend modes (expense, fixed_asset, supplier_payment, employee_advance) plus advance recovery', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t06-');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };
    insertGenericSupplier(db, 'sup_t06', 'SUP-T06', 'مورد عام');

    const wallet = executeRegisteredAction(
      'custody.wallet.create',
      { branch_id: branchId, name: 'عهدة الصرف الشاملة', wallet_kind: 'personal_custody', allow_negative: true },
      { ...ctx, idempotencyKey: 'p14_t06_w' },
    ).data as CustodyWalletOutput;

    // 1. Expense
    executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: wallet.wallet_id,
        spend_kind: 'expense',
        target_account_id: 'acc_6010',
        amount_piasters: 50000,
        operational_date: '2026-10-10',
        description: 'مصروف تشغيل',
      },
      { ...ctx, idempotencyKey: 'p14_t06_s1' },
    );

    // 2. Fixed Asset
    const faTx = executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: wallet.wallet_id,
        spend_kind: 'fixed_asset',
        target_account_id: 'acc_1520',
        asset_name: 'طاولات وكراسي تجهيز',
        amount_piasters: 120000,
        operational_date: '2026-10-11',
        description: 'شراء أصل طاولات وكراسي',
      },
      { ...ctx, idempotencyKey: 'p14_t06_s2' },
    ).data as CustodyTransactionOutput;
    expect(faTx.fixed_asset_id).toBeTruthy();

    // 3. Supplier Payment
    const supTx = executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: wallet.wallet_id,
        spend_kind: 'supplier_payment',
        supplier_id: 'sup_t06',
        amount_piasters: 80000,
        operational_date: '2026-10-12',
        description: 'سداد لمورد عام',
      },
      { ...ctx, idempotencyKey: 'p14_t06_s3' },
    ).data as CustodyTransactionOutput;
    expect(supTx.payment_entry_id).toBeTruthy();

    // 4. Employee Advance (isolated in 1150, zero impact on 2010 AP)
    executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: wallet.wallet_id,
        spend_kind: 'employee_advance',
        employee_name: 'موظف موقع 1',
        amount_piasters: 60000,
        operational_date: '2026-10-13',
        description: 'سلفة موظف موقع 1',
      },
      { ...ctx, idempotencyKey: 'p14_t06_s4' },
    );

    // 5. Partial recovery
    executeRegisteredAction(
      'custody.advance.recover',
      {
        branch_id: branchId,
        wallet_id: wallet.wallet_id,
        employee_name: 'موظف موقع 1',
        amount_piasters: 25000,
        operational_date: '2026-10-20',
      },
      { ...ctx, idempotencyKey: 'p14_t06_rec' },
    );

    const summary = executeRegisteredAction(
      'custody.summary.read',
      { branch_id: branchId, from_date: '2026-10-01', to_date: '2026-10-31' },
      { ...ctx, idempotencyKey: 'p14_t06_sum' },
    ).data as CustodySummaryOutput;

    expect(summary.employee_advances_balance_piasters).toBe(35000);
    expect(summary.fixed_assets_total_piasters).toBe(120000);
    expect(summary.trial_balance_variance_piasters).toBe(0);
  });

  it('P14-T07: manages non-POS revenue sources and branch operational_day_cutoff_time (03:30)', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t07-');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };

    // Cutoff calculation test
    expect(computeOperationalDate('2026-10-15T02:15:00Z', '03:30')).toBe('2026-10-14');
    expect(computeOperationalDate('2026-10-15T04:00:00Z', '03:30')).toBe('2026-10-15');

    const cutoffRes = executeRegisteredAction(
      'accounting.branchCutoff.set',
      { branch_id: branchId, operational_day_cutoff_time: '03:30' },
      { ...ctx, idempotencyKey: 'p14_t07_cut' },
    ).data as { operational_day_cutoff_time: string };
    expect(cutoffRes.operational_day_cutoff_time).toBe('03:30');

    const wallet = executeRegisteredAction(
      'custody.wallet.create',
      { branch_id: branchId, name: 'خزينة التحصيل', wallet_kind: 'main_safe' },
      { ...ctx, idempotencyKey: 'p14_t07_w' },
    ).data as CustodyWalletOutput;

    const src = executeRegisteredAction(
      'custody.revenueSource.create',
      { branch_id: branchId, name: 'بوابة تذاكر عامة', source_kind: 'tickets' },
      { ...ctx, idempotencyKey: 'p14_t07_rs' },
    ).data as CustodyRevenueSourceOutput;
    expect(src.revenue_account_code.startsWith('4')).toBe(true);

    executeRegisteredAction(
      'custody.revenue.record',
      {
        branch_id: branchId,
        revenue_source_id: src.revenue_source_id,
        wallet_id: wallet.wallet_id,
        amount_piasters: 420000,
        operational_date: '2026-10-14',
        payment_method: 'cash',
      },
      { ...ctx, idempotencyKey: 'p14_t07_rev' },
    );

    expect(sumTrialBalanceVariance(db)).toBe(0);
  });

  it('P14-T08: gates Owner Financing on live Owner PIN and enforces reversal-only cancellation across custody transactions', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t08-', '5678');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };

    const wallet = executeRegisteredAction(
      'custody.wallet.create',
      { branch_id: branchId, name: 'عهدة تمويل', wallet_kind: 'personal_custody' },
      { ...ctx, idempotencyKey: 'p14_t08_w' },
    ).data as CustodyWalletOutput;

    // Wrong Owner PIN blocked
    expect(() => {
      executeRegisteredAction(
        'custody.ownerFinancing.record',
        {
          branch_id: branchId,
          wallet_id: wallet.wallet_id,
          direction: 'in',
          amount_piasters: 1000000,
          owner_pin: '0000',
          operational_date: '2026-10-08',
        },
        { ...ctx, idempotencyKey: 'p14_t08_bad_pin' },
      );
    }).toThrow();

    // Valid Owner PIN succeeds and posts to 2050
    const fin = executeRegisteredAction(
      'custody.ownerFinancing.record',
      {
        branch_id: branchId,
        wallet_id: wallet.wallet_id,
        direction: 'in',
        amount_piasters: 1000000,
        owner_pin: '5678',
        operational_date: '2026-10-08',
        description: 'تمويل مالك للتشغيل',
      },
      { ...ctx, idempotencyKey: 'p14_t08_ok' },
    ).data as CustodyTransactionOutput;
    expect(fin.docstatus).toBe(1);

    // Reversal-only cancel keeps historical row & restores balance to 0
    const rev = executeRegisteredAction(
      'custody.transaction.cancel',
      { tx_id: fin.tx_id, cancel_reason: 'عكس للتحقق' },
      { ...ctx, idempotencyKey: 'p14_t08_cancel' },
    ).data as CustodyTransactionOutput;
    expect(rev.docstatus).toBe(2);
    expect(rev.reversal_journal_entry_id).toBeTruthy();

    const summary = executeRegisteredAction(
      'custody.summary.read',
      { branch_id: branchId, from_date: '2026-10-01', to_date: '2026-10-31' },
      { ...ctx, idempotencyKey: 'p14_t08_sum' },
    ).data as CustodySummaryOutput;
    expect(summary.owner_financing_balance_piasters).toBe(0);
    expect(summary.trial_balance_variance_piasters).toBe(0);
  });

  it('P14-T09: runs NexBooks + NexCustody seamlessly with NexCash & NexKitchen disabled over HTTP and enforces 403 PLUGIN_DISABLED on NexCustody toggle-off across HTTP & MCP', { timeout: 60000 }, async () => {
    const { db, dbPath } = setupFreshBranchWithOwner('nexcore-p14-t09-', '1234');
    const server = await startWebShellServer({
      db,
      dbPath,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const cookie = await loginAsOwner(server.url, '1234');
    const headers = { Cookie: cookie, 'Content-Type': 'application/json' };

    // Disable NexCash & NexKitchen manually
    for (const pid of ['nexcore.plugin.nexcash', 'nexcore.plugin.nexkitchen']) {
      const tRes = await fetch(`${server.url}/api/plugins/toggle`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: pid,
          enabled: false,
          cascade_dependents: true,
        }),
      });
      expect(tRes.status).toBe(200);
    }

    // Create custody wallet & shift-free expense over HTTP while POS is completely OFF
    const walRes = await fetch(`${server.url}/api/custody/wallets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        name: 'عهدة بدون كاشير',
        wallet_kind: 'personal_custody',
      }),
    });
    expect(walRes.status).toBe(201);
    const walJson = (await walRes.json()) as { wallet: { wallet_id: string } };
    const walletId = walJson.wallet.wallet_id;

    const boRes = await fetch(`${server.url}/api/accounting/backoffice-expenses`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        expense_date: '2026-10-15',
        expense_account_id: 'acc_6010',
        paid_from_account_id: 'acc_1020',
        amount_piasters: 25000,
        payment_method: 'cash',
      }),
    });
    expect(boRes.status).toBe(201);
    const boJson = (await boRes.json()) as { expense: { backoffice_expense_id: string } };
    const backofficeExpenseId = boJson.expense.backoffice_expense_id;

    // Seed second branch (branch_br2) with active plugins & its own wallet for cross-branch isolation checks
    db.prepare(
      `INSERT INTO branches (id, organization_id, code, name, is_active, is_local_server, created_at)
       VALUES ('branch_br2', 'org_default', 'BR2', 'الفرع الثاني', 1, 0, '2026-01-01T00:00:00Z')`,
    ).run();
    const walBr2Res = await fetch(`${server.url}/api/custody/wallets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br2',
        name: 'عهدة الفرع الثاني',
        wallet_kind: 'sub_safe',
      }),
    });
    expect(walBr2Res.status).toBe(201);
    const walBr2Id = ((await walBr2Res.json()) as { wallet: { wallet_id: string } }).wallet.wallet_id;

    // P1-R2-01 multi-branch Owner operations without ?branch_id= query preserve branch_br2 and propagate resolvedEntityBranch
    const br2ExpRes = await fetch(`${server.url}/api/accounting/backoffice-expenses`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br2',
        expense_date: '2026-10-16',
        expense_account_id: 'acc_6010',
        paid_from_account_id: 'acc_1020',
        amount_piasters: 15000,
        payment_method: 'cash',
      }),
    });
    expect(br2ExpRes.status).toBe(201);
    const br2ExpJson = (await br2ExpRes.json()) as {
      expense: { backoffice_expense_id: string; branch_id: string };
    };
    expect(br2ExpJson.expense.branch_id).toBe('branch_br2');

    const br2ExpCancelRes = await fetch(
      `${server.url}/api/accounting/backoffice-expenses/${br2ExpJson.expense.backoffice_expense_id}/cancel`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ cancel_reason: 'ok' }),
      },
    );
    expect(br2ExpCancelRes.status).toBe(200);

    const br2WalPutRes = await fetch(`${server.url}/api/custody/wallets/${walBr2Id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ name: 'عهدة الفرع الثاني المعدلة' }),
    });
    expect(br2WalPutRes.status).toBe(200);
    const br2WalPutJson = (await br2WalPutRes.json()) as {
      wallet: { branch_id: string; name: string };
    };
    expect(br2WalPutJson.wallet.branch_id).toBe('branch_br2');
    expect(br2WalPutJson.wallet.name).toBe('عهدة الفرع الثاني المعدلة');

    const br2SettleRes = await fetch(
      `${server.url}/api/custody/reports/settlement?wallet_id=${encodeURIComponent(walBr2Id)}&from_date=2026-10-01&to_date=2026-10-31`,
      { headers },
    );
    expect(br2SettleRes.status).toBe(200);
    const br2SettleJson = (await br2SettleRes.json()) as {
      settlement: { wallet: { branch_id: string } };
    };
    expect(br2SettleJson.settlement.wallet.branch_id).toBe('branch_br2');

    // P1-R3-01 regression: non-zero opening balance in custody.wallet.create enforces live Owner PIN atomically (rollback on bad PIN, balanced GL on valid PIN)
    const badObWalRes = await fetch(`${server.url}/api/custody/wallets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        name: 'عهدة رصيد افتتاحي خاطئ',
        wallet_kind: 'personal_custody',
        allow_negative: true,
        opening_balance_piasters: -50000,
        opening_date: '2026-10-01',
        owner_pin: '9999',
      }),
    });
    expect(badObWalRes.status).toBe(403);
    const orphanWallet = db
      .prepare("SELECT id FROM custody_wallets WHERE name = 'عهدة رصيد افتتاحي خاطئ'")
      .get();
    expect(orphanWallet).toBeUndefined();

    const okObWalRes = await fetch(`${server.url}/api/custody/wallets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        name: 'عهدة رصيد افتتاحي صحيح',
        wallet_kind: 'personal_custody',
        allow_negative: true,
        opening_balance_piasters: -50000,
        opening_date: '2026-10-01',
        owner_pin: '1234',
      }),
    });
    expect(okObWalRes.status).toBe(201);
    const okObWalJson = (await okObWalRes.json()) as {
      wallet: { balance_piasters: number };
    };
    expect(okObWalJson.wallet.balance_piasters).toBe(-50000);
    expect(sumTrialBalanceVariance(db)).toBe(0);

    // Disable NexCustody on branch_br1 -> 403 PLUGIN_DISABLED on HTTP & MCP (even when branch_id is omitted) while NexBooks remains 200
    await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexcustody',
        enabled: false,
      }),
    });

    const lockedHttp = await fetch(`${server.url}/api/custody/summary?branch_id=branch_br1`, { headers });
    expect(lockedHttp.status).toBe(403);
    const lockedJson = (await lockedHttp.json()) as { code?: string };
    expect(lockedJson.code).toBe('PLUGIN_DISABLED');

    // Parameterized & query routes without branch_id still resolve entity branch_id and enforce PLUGIN_DISABLED
    const lockedPutWallet = await fetch(`${server.url}/api/custody/wallets/${walletId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ name: 'محاولة تعديل بعد التعطيل' }),
    });
    expect(lockedPutWallet.status).toBe(403);
    expect(((await lockedPutWallet.json()) as { code?: string }).code).toBe('PLUGIN_DISABLED');

    const lockedSettlement = await fetch(
      `${server.url}/api/custody/reports/settlement?wallet_id=${encodeURIComponent(walletId)}&from_date=2026-10-01&to_date=2026-10-31`,
      { headers },
    );
    expect(lockedSettlement.status).toBe(403);
    expect(((await lockedSettlement.json()) as { code?: string }).code).toBe('PLUGIN_DISABLED');

    const lockedUnifiedAction = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'custody.wallet.update',
        input: { wallet_id: walletId, name: 'x' },
      }),
    });
    expect(lockedUnifiedAction.status).toBe(403);
    expect(((await lockedUnifiedAction.json()) as { code?: string }).code).toBe('PLUGIN_DISABLED');

    // Cross-branch ownership guards: mismatched branch_id or branch-scoped MCP token targeting branch_br1 wallet from branch_br2
    const crossBranchWallet = await fetch(`${server.url}/api/custody/wallets/${walletId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ branch_id: 'branch_br2', name: 'cross' }),
    });
    expect(crossBranchWallet.status).toBe(403);

    const crossBranchExpense = await fetch(
      `${server.url}/api/accounting/backoffice-expenses/${backofficeExpenseId}/cancel`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ branch_id: 'branch_br2', cancel_reason: 'cross' }),
      },
    );
    expect(crossBranchExpense.status).toBe(403);

    const unknownSubRoute = await fetch(
      `${server.url}/api/accounting/backoffice-expenses/${backofficeExpenseId}/unknown-op`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ branch_id: 'branch_br1' }),
      },
    );
    expect(unknownSubRoute.status).toBe(404);

    const mcpAuth: McpTokenAuthResult = { authorized: true, source: 'static', allBranches: true };
    const lockedMcp = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'custody.summary.read', arguments: { branch_id: 'branch_br1' } },
      },
      { db, auth: mcpAuth },
    );
    expect(lockedMcp?.error?.code).toBe(-32003);

    const scopedMcpAuth: McpTokenAuthResult = {
      authorized: true,
      source: 'static',
      allBranches: false,
      branchId: 'branch_br2',
    };
    const crossMcpSettlement = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'custody.report.settlement',
          arguments: { wallet_id: walletId, from_date: '2026-10-01', to_date: '2026-10-31' },
        },
      },
      { db, auth: scopedMcpAuth },
    );
    expect(crossMcpSettlement?.error?.code).toBe(-32003);

    const blockedProposal = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'nexpilot.proposal.create',
          arguments: {
            branch_id: 'branch_br1',
            action_name: 'custody.ownerFinancing.record',
            payload: { wallet_id: walletId, direction: 'in', amount_piasters: 10000 },
          },
        },
      },
      { db, auth: mcpAuth },
    );
    expect(blockedProposal?.error?.code).toBe(-32003);

    // P1-R3-02 regression: disabling NexStock (alongside NexCash & NexKitchen) preserves bootstrap.suppliers and supplier bills in NexBooks
    insertGenericSupplier(db, 'sup_nonstock_1', 'SUP-NS1', 'مورد خدمات مستقل');
    const stockOffRes = await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexstock',
        enabled: false,
      }),
    });
    expect(stockOffRes.status).toBe(200);

    const bootAfterStockOff = await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, {
      headers,
    });
    expect(bootAfterStockOff.status).toBe(200);
    const bootJson = (await bootAfterStockOff.json()) as {
      data?: { suppliers?: Array<{ id: string; name: string }> };
    };
    expect(bootJson.data?.suppliers?.some((s) => s.id === 'sup_nonstock_1')).toBe(true);

    const billWithStockOff = await fetch(`${server.url}/api/accounting/supplier-bills`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        supplier_id: 'sup_nonstock_1',
        bill_date: '2026-10-15',
        save_as_draft: false,
        lines: [
          {
            line_kind: 'service_expense',
            target_account_id: 'acc_6010',
            description: 'خدمة صيانة بدون مخزون',
            quantity: 1,
            unit_price_piasters: 30000,
            line_vat_piasters: 0,
          },
        ],
      }),
    });
    expect(billWithStockOff.status).toBe(201);

    const booksStillOk = await fetch(`${server.url}/api/accounting/overview?branch_id=branch_br1`, { headers });
    expect(booksStillOk.status).toBe(200);
  });

  it('P14-T10: expands Excel Importer with optional accounts, custody_wallets (with negative opening balance), revenue_sources, fixed_assets, and supplier_opening_balances idempotently', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t10-', '1234');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };

    const b64 = buildMultiSheetXlsxBuffer([
      {
        name: 'الحسابات',
        headers: ['الكود', 'الاسم', 'كود_الأب', 'النوع'],
        rows: [['6085', 'مصروفات ضيافة واستقبال', '6000', 'expense']],
      },
      {
        name: 'الخزائن_والعهد',
        headers: ['الكود', 'الاسم', 'النوع', 'المسؤول', 'سماح_بالسالب', 'الرصيد_الافتتاحي_جنيه'],
        rows: [['WAL-MAIN', 'عهدة التشغيل', 'عهدة شخصية', 'أمين العهدة', 1, -34000]],
      },
      {
        name: 'مصادر_الإيراد',
        headers: ['الكود', 'الاسم', 'النوع', 'التصنيف_الفرعي'],
        rows: [['REV-TKT', 'بوابة التذاكر', 'tickets', 'دخول']],
      },
      {
        name: 'الأصول_الثابتة',
        headers: ['الاسم', 'كود_الحساب', 'تاريخ_الشراء', 'القيمة_جنيه', 'ملاحظات'],
        rows: [['منشأة رئيسية', '1510', '2026-10-01', 50000, 'أصل ثابت']],
      },
      {
        name: 'أرصدة_الموردين',
        headers: ['اسم_المورد', 'رقم_الفاتورة', 'التاريخ', 'المبلغ_جنيه', 'كود_الحساب', 'البيان'],
        rows: [['مورد افتتاحي عام', 'OB-001', '2026-10-01', 12500, '6010', 'رصيد افتتاحي']],
      },
    ]).toString('base64');

    const prev = executeRegisteredAction(
      'core.onboarding.preview',
      { branch_id: branchId, warehouse_id: 'wh_br1_main', base64_xlsx: b64 },
      { ...ctx, idempotencyKey: 'p14_t10_prev' },
    ).data as {
      counts: Record<string, { to_create: number }>;
      opening_summary: { requires_owner_pin: boolean };
    };
    expect(prev.counts['custody_wallets']?.to_create).toBe(1);
    expect(prev.counts['revenue_sources']?.to_create).toBe(1);
    expect(prev.counts['fixed_assets']?.to_create).toBe(1);
    expect(prev.counts['supplier_opening_balances']?.to_create).toBe(1);
    expect(prev.opening_summary.requires_owner_pin).toBe(true);

    const imp1 = executeRegisteredAction(
      'core.onboarding.import',
      { branch_id: branchId, warehouse_id: 'wh_br1_main', base64_xlsx: b64, owner_pin: '1234' },
      { ...ctx, idempotencyKey: 'p14_t10_imp1' },
    ).data as { trial_balance_variance_piasters: number; created: Record<string, number> };
    expect(imp1.trial_balance_variance_piasters).toBe(0);
    expect(imp1.created['custody_wallets']).toBe(1);

    // Idempotent second preview skips everything already created
    const prev2 = executeRegisteredAction(
      'core.onboarding.preview',
      { branch_id: branchId, warehouse_id: 'wh_br1_main', base64_xlsx: b64 },
      { ...ctx, idempotencyKey: 'p14_t10_prev2' },
    ).data as { counts: Record<string, { to_create: number; to_skip: number }> };
    expect(prev2.counts['custody_wallets']?.to_create).toBe(0);
    expect(prev2.counts['custody_wallets']?.to_skip).toBe(1);
  });

  it('P14-T11: passes full generic Shadow Month closing reconciliation matching October benchmarks at 0 piaster variance with NexCash/NexKitchen disabled', () => {
    const { db, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t11-', '4321');
    const ctx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };

    // Turn off POS & KDS via Manual Mode
    const harness = new NexCorePluginHarness();
    harness.setPluginEnabled(db, branchId, 'nexcore.plugin.nexkitchen', false, {
      actorId,
      deviceId,
    });
    harness.setPluginEnabled(db, branchId, 'nexcore.plugin.nexcash', false, {
      actorId,
      deviceId,
    });

    // Seed anonymous general suppliers
    insertGenericSupplier(db, 'sup_sm_1', 'SUP-SM1', 'مورد منشآت رقم 1');
    insertGenericSupplier(db, 'sup_sm_2', 'SUP-SM2', 'مقاول خدمات رقم 2');

    // Custody Wallet with opening -34,000.00 EGP (-3,400,000 piasters)
    const custody = executeRegisteredAction(
      'custody.wallet.create',
      {
        branch_id: branchId,
        name: 'عهدة التشغيل الموحدة',
        wallet_kind: 'personal_custody',
        holder_name: 'أمين العهدة الرئيسي',
        allow_negative: true,
      },
      { ...ctx, idempotencyKey: 'p14_t11_wal' },
    ).data as CustodyWalletOutput;
    executeRegisteredAction(
      'accounting.openingBalance.set',
      {
        branch_id: branchId,
        account_id: custody.account_id,
        contra_equity_account_id: 'acc_3010',
        amount_piasters: -3400000,
        as_of_date: '2026-09-30',
        owner_pin: '4321',
      },
      { ...ctx, idempotencyKey: 'p14_t11_wal_ob' },
    );

    // 8 Revenue Sources totaling 507,860.00 EGP (50,786,000 piasters)
    const revItems: Array<[string, CustodyRevenueSourceOutput['source_kind'], number]> = [
      ['مصدر تذاكر دخول', 'tickets', 18000000],
      ['إيجار قاعة رئيسية', 'tenant_rent', 12000000],
      ['إيجار وحدة تجارية أ', 'tenant_rent', 7500000],
      ['إيجار وحدة تجارية ب', 'tenant_rent', 6000000],
      ['استرداد كهرباء مستأجرين', 'utility_recovery', 2800000],
      ['استرداد مياه وخدمات', 'utility_recovery', 1950000],
      ['نشاط فرعي 1', 'sub_activity', 1536000],
      ['نشاط فرعي 2', 'sub_activity', 1000000],
    ];
    for (let i = 0; i < revItems.length; i += 1) {
      const [name, kind, amt] = revItems[i]!;
      const src = executeRegisteredAction(
        'custody.revenueSource.create',
        { branch_id: branchId, name, source_kind: kind },
        { ...ctx, idempotencyKey: `p14_t11_rs_${i}` },
      ).data as CustodyRevenueSourceOutput;
      executeRegisteredAction(
        'custody.revenue.record',
        {
          branch_id: branchId,
          revenue_source_id: src.revenue_source_id,
          wallet_id: custody.wallet_id,
          amount_piasters: amt,
          operational_date: `2026-10-${String(i + 2).padStart(2, '0')}`,
          payment_method: 'cash',
        },
        { ...ctx, idempotencyKey: `p14_t11_rc_${i}` },
      );
    }

    // Owner Financing IN = 287,385.00 EGP (28,738,500 piasters)
    executeRegisteredAction(
      'custody.ownerFinancing.record',
      {
        branch_id: branchId,
        wallet_id: custody.wallet_id,
        direction: 'in',
        amount_piasters: 28738500,
        owner_pin: '4321',
        operational_date: '2026-10-03',
        description: 'تمويل مالك خلال الشهر',
      },
      { ...ctx, idempotencyKey: 'p14_t11_of' },
    );

    // Operating Expenses = 262,520.00 EGP (26,252,000 piasters) -> OpProfit = +245,340.00 EGP
    executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custody.wallet_id,
        spend_kind: 'expense',
        target_account_id: 'acc_6010',
        amount_piasters: 26252000,
        operational_date: '2026-10-15',
        category_label: 'تشغيل وإدارة',
        description: 'إجمالي مصروفات التشغيل',
      },
      { ...ctx, idempotencyKey: 'p14_t11_opex' },
    );

    // Capital Asset License = 246,200.00 EGP (24,620,000 piasters) in 1540
    executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custody.wallet_id,
        spend_kind: 'fixed_asset',
        target_account_id: 'acc_1540',
        asset_name: 'رخصة تشغيلية طويلة الأجل',
        amount_piasters: 24620000,
        operational_date: '2026-10-16',
        category_label: 'تراخيص حكومية',
        description: 'رخصة تشغيلية طويلة الأجل',
      },
      { ...ctx, idempotencyKey: 'p14_t11_lic' },
    );

    // Supplier Bill #1: Structure Fixed Asset 360,000.00 EGP -> 178,805.00 settled from custody
    const bill1 = executeRegisteredAction(
      'accounting.supplierBill.create',
      {
        branch_id: branchId,
        supplier_id: 'sup_sm_1',
        bill_date: '2026-10-10',
        save_as_draft: false,
        lines: [
          {
            line_kind: 'fixed_asset',
            target_account_id: 'acc_1510',
            asset_name: 'منشأة وهيكل إنشائي',
            description: 'توريد وتركيب منشأة ثابتة',
            quantity: 1,
            unit_price_piasters: 36000000,
            line_vat_piasters: 0,
          },
        ],
      },
      { ...ctx, idempotencyKey: 'p14_t11_b1' },
    ).data as SupplierBillRecordOutput;

    // Supplier Bill #2: Prior-month (Sept) Contracting 73,500.00 EGP -> settled in full during Oct from custody
    const bill2 = executeRegisteredAction(
      'accounting.supplierBill.create',
      {
        branch_id: branchId,
        supplier_id: 'sup_sm_2',
        bill_date: '2026-09-25',
        save_as_draft: false,
        lines: [
          {
            line_kind: 'service_expense',
            target_account_id: 'acc_6010',
            description: 'تسوية مقاول مرافق سابقة',
            quantity: 1,
            unit_price_piasters: 7350000,
            line_vat_piasters: 0,
          },
        ],
      },
      { ...ctx, idempotencyKey: 'p14_t11_b2' },
    ).data as SupplierBillRecordOutput;

    executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custody.wallet_id,
        spend_kind: 'supplier_payment',
        supplier_id: 'sup_sm_2',
        amount_piasters: bill2.total_piasters,
        operational_date: '2026-10-18',
        description: 'سداد مقاول #2 بالكامل',
      },
      { ...ctx, idempotencyKey: 'p14_t11_pay2' },
    );

    executeRegisteredAction(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custody.wallet_id,
        spend_kind: 'supplier_payment',
        supplier_id: 'sup_sm_1',
        amount_piasters: 17880500,
        operational_date: '2026-10-20',
        description: 'دفعة من مستحقات المنشأة الثابتة',
      },
      { ...ctx, idempotencyKey: 'p14_t11_pay1' },
    );
    expect(bill1.total_piasters).toBe(36000000);

    // Note on bill2: we used 1510 above so OpEx P&L stays exact 262,520.00 EGP; let's assert summary & settlement!
    const summary = executeRegisteredAction(
      'custody.summary.read',
      { branch_id: branchId, from_date: '2026-10-01', to_date: '2026-10-31' },
      { ...ctx, idempotencyKey: 'p14_t11_sum' },
    ).data as CustodySummaryOutput;

    expect(summary.month_revenue_piasters).toBe(50786000);
    expect(summary.month_opex_piasters).toBe(26252000);
    expect(summary.month_net_operating_profit_piasters).toBe(24534000);
    expect(summary.owner_financing_balance_piasters).toBe(28738500);
    expect(summary.custodies_net_piasters).toBe(22000);
    expect(summary.trial_balance_variance_piasters).toBe(0);

    const settlement = executeRegisteredAction(
      'custody.report.settlement',
      { wallet_id: custody.wallet_id, from_date: '2026-10-01', to_date: '2026-10-31' },
      { ...ctx, idempotencyKey: 'p14_t11_settle' },
    ).data as CustodySettlementOutput;

    expect(settlement.opening_balance_piasters).toBe(-3400000);
    expect(settlement.closing_balance_piasters).toBe(22000);
    expect(settlement.variance_piasters).toBe(0);
    expect(settlement.system_trial_balance_variance_piasters).toBe(0);

    const stmt1 = executeRegisteredAction(
      'accounting.party.statement',
      { party_type: 'supplier', party_id: 'sup_sm_1', branch_id: branchId },
      { ...ctx, idempotencyKey: 'p14_t11_st1' },
    ).data as PartyStatementOutput;
    expect(stmt1.gl_reconciliation.variance_piasters).toBe(0);
    expect(stmt1.closing_balance_piasters).toBe(36000000 - 17880500);

    // P1-R2-02 regression: closing the October 2026 period (closing P&L to 3030) must NOT zero custody.summary.read metrics
    executeRegisteredAction(
      'accounting.period.close',
      {
        branch_id: branchId,
        year: 2026,
        month: 10,
        closed_by_user_id: actorId,
        close_to_retained_earnings: true,
      },
      { ...ctx, idempotencyKey: 'p14_t11_close_oct' },
    );
    const summaryAfterClose = executeRegisteredAction(
      'custody.summary.read',
      { branch_id: branchId, from_date: '2026-10-01', to_date: '2026-10-31' },
      { ...ctx, idempotencyKey: 'p14_t11_sum_after_close' },
    ).data as CustodySummaryOutput;
    expect(summaryAfterClose.month_revenue_piasters).toBe(50786000);
    expect(summaryAfterClose.month_opex_piasters).toBe(26252000);
    expect(summaryAfterClose.month_net_operating_profit_piasters).toBe(24534000);
    expect(summaryAfterClose.trial_balance_variance_piasters).toBe(0);
  });

  it('P14-T12: verifies ADR-025 exists, CLI --list equals lint:parity action count, and NexPilot package remains untouched', () => {
    const adrPath = path.join(ROOT_DIR, 'docs/architecture/adr/ADR-025-phase14-nexcustody-non-pos-erp.md');
    expect(fs.existsSync(adrPath)).toBe(true);

    const registeredCount = listRegisteredActions().length;
    const parityOut = execFileSync('node', [path.join(ROOT_DIR, 'scripts/lint-agent-parity.mjs')], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    expect(parityOut).toContain(`${registeredCount} registered actions`);

    // Zero hardcoded benchmark project names inside packages/, modules/, or apps/web-shell/
    for (const target of [
      'packages/database/src/migrations-v27.ts',
      'packages/plugin-harness/src/plugins/nexcustody-plugin.ts',
      'apps/web-shell/client/src/pages/CustodyPage.tsx',
    ]) {
      const content = fs.readFileSync(path.join(ROOT_DIR, target), 'utf8').toLowerCase();
      expect(content).not.toContain('thebridge');
      expect(content).not.toContain('the bridge');
    }
  });

  it('P14-T13: runs all NexCustody writes, Opening Balances, and Owner Financing through NexPilot dry-run proposals with 0 leakage and flexible Owner delegation double-lock', { timeout: 60000 }, async () => {
    const { db, dbPath, actorId, deviceId, branchId } = setupFreshBranchWithOwner('nexcore-p14-t13-', '1234');
    const server = await startWebShellServer({
      db,
      dbPath,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCtx = { db, actorId, actorType: 'user' as const, deviceId, branchId, idempotencyKey: '' };
    insertGenericSupplier(db, 'sup_p13_1', 'SUP-P13-1', 'مورد مقترحات عام');

    // Seed an active accountant user with their own live PIN ('7788')
    const accRole = db.prepare("SELECT id FROM roles WHERE code = 'accountant' LIMIT 1").get() as { id: string };
    const accountantId = 'user_accountant_p14_t13';
    db.prepare(
      `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
       VALUES (?, 'org_default', ?, 'محاسب مفوض للاختبار', ?, ?, 1, '2026-12-01T00:00:00Z')`,
    ).run(accountantId, branchId, hashPinOrPassword('7788'), accRole.id);

    const snapshotCounts = () => {
      const count = (table: string): number =>
        Number((db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
      return {
        custody_wallets: count('custody_wallets'),
        custody_revenue_sources: count('custody_revenue_sources'),
        custody_transactions: count('custody_transactions'),
        journal_entries: count('journal_entries'),
        journal_lines: count('journal_lines'),
        accounts: count('accounts'),
        fixed_assets: count('fixed_assets'),
        payment_entries: count('payment_entries'),
      };
    };

    const proposeAndAssertZeroLeakage = (
      actionName: string,
      payload: Record<string, unknown>,
      summaryAr: string,
      proposerId = actorId,
      proposerType: 'user' | 'ai_agent' = 'user',
    ) => {
      const before = snapshotCounts();
      const proposal = createDryRunProposal(db, {
        branchId,
        actionName,
        payload,
        proposedByAgentId: 'opencode',
        summaryAr,
        actorType: proposerType,
        actorId: proposerId,
        deviceId,
      });
      const after = snapshotCounts();
      expect(after).toEqual(before);
      const saved = db
        .prepare('SELECT value_json FROM settings WHERE key = ?')
        .get(`nexpilot_proposal:${proposal.proposal_id}`) as { value_json: string };
      expect(saved.value_json).not.toContain('1234');
      expect(saved.value_json).not.toContain('7788');
      expect(saved.value_json).not.toContain('"owner_pin"');
      return proposal;
    };

    // 1. Create safe + personal custody wallet (one with opening balance and NO PIN in proposal payload)
    const pSafe = proposeAndAssertZeroLeakage(
      'custody.wallet.create',
      {
        branch_id: branchId,
        name: 'خزنة المقترحات الرئيسية',
        wallet_kind: 'main_safe',
        allow_negative: false,
        opening_balance_piasters: 1000000,
        opening_date: '2026-12-01',
      },
      'إنشاء خزنة رئيسية برصيد افتتاحي 10,000 ج.م',
    );
    const execSafe = approveAndExecuteProposal(db, {
      proposalId: pSafe.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    });
    const safeWallet = execSafe.execution_result as CustodyWalletOutput;
    expect(safeWallet.balance_piasters).toBe(1000000);

    const pCustody = proposeAndAssertZeroLeakage(
      'custody.wallet.create',
      {
        branch_id: branchId,
        name: 'عهدة تشغيل المقترحات',
        wallet_kind: 'personal_custody',
        holder_name: 'أمين العهدة',
        allow_negative: true,
      },
      'إنشاء عهدة شخصية بدون رصيد افتتاحي',
    );
    const custodyWallet = approveAndExecuteProposal(db, {
      proposalId: pCustody.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    }).execution_result as CustodyWalletOutput;

    // 2. Create revenue source + multi-day custody.revenue.record (reproducing Dec 1-4 flow)
    const pRevSrc = proposeAndAssertZeroLeakage(
      'custody.revenueSource.create',
      {
        branch_id: branchId,
        name: 'مصدر إيراد تذاكر',
        source_kind: 'tickets',
      },
      'فتح مصدر إيراد تذاكر',
    );
    const revSrc = approveAndExecuteProposal(db, {
      proposalId: pRevSrc.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    }).execution_result as CustodyRevenueSourceOutput;

    const decAmounts = [550000, 508000, 1676000, 2082000];
    const revProposals = decAmounts.map((amt, idx) =>
      proposeAndAssertZeroLeakage(
        'custody.revenue.record',
        {
          branch_id: branchId,
          wallet_id: custodyWallet.wallet_id,
          revenue_source_id: revSrc.revenue_source_id,
          amount_piasters: amt,
          operational_date: `2026-12-0${idx + 1}`,
          payment_method: 'cash',
          description: `إغلاق يومي 0${idx + 1}-12-2026`,
        },
        `تسجيل إيراد يوم 0${idx + 1}-12-2026`,
      ),
    );
    const revTxIds: string[] = [];
    for (const rp of revProposals) {
      const done = approveAndExecuteProposal(db, {
        proposalId: rp.proposal_id,
        approverUserId: actorId,
        approverPin: '1234',
        deviceId,
      });
      revTxIds.push((done.execution_result as CustodyTransactionOutput).tx_id);
    }

    // 3. Transfer between safe & custody
    const pXfer = proposeAndAssertZeroLeakage(
      'custody.transfer.record',
      {
        branch_id: branchId,
        from_wallet_id: safeWallet.wallet_id,
        to_wallet_id: custodyWallet.wallet_id,
        amount_piasters: 200000,
        operational_date: '2026-12-05',
        description: 'تغذية العهدة من الخزنة',
      },
      'تحويل 2,000 ج.م من الخزنة للعهدة',
    );
    approveAndExecuteProposal(db, {
      proposalId: pXfer.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    });

    // 4. All 4 custody.spend.record modes + advance.recover
    const pExp = proposeAndAssertZeroLeakage(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        spend_kind: 'expense',
        target_account_id: 'acc_6010',
        amount_piasters: 50000,
        operational_date: '2026-12-05',
        description: 'مصروف تشغيل من العهدة',
      },
      'مصروف تشغيل 500 ج.م',
    );
    approveAndExecuteProposal(db, {
      proposalId: pExp.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    });

    const pFa = proposeAndAssertZeroLeakage(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        spend_kind: 'fixed_asset',
        target_account_id: 'acc_1510',
        asset_name: 'تجهيز مكتبي ثابت',
        amount_piasters: 150000,
        operational_date: '2026-12-05',
        description: 'شراء أصل ثابت من العهدة',
      },
      'شراء أصل ثابت 1,500 ج.م',
    );
    const faTx = approveAndExecuteProposal(db, {
      proposalId: pFa.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    }).execution_result as CustodyTransactionOutput;

    const pSup = proposeAndAssertZeroLeakage(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        spend_kind: 'supplier_payment',
        supplier_id: 'sup_p13_1',
        amount_piasters: 100000,
        operational_date: '2026-12-05',
        description: 'دفعة مورد من العهدة',
      },
      'سداد مورد 1,000 ج.م',
    );
    const supTx = approveAndExecuteProposal(db, {
      proposalId: pSup.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    }).execution_result as CustodyTransactionOutput;

    const pAdv = proposeAndAssertZeroLeakage(
      'custody.spend.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        spend_kind: 'employee_advance',
        employee_name: 'موظف تجريبي',
        amount_piasters: 30000,
        operational_date: '2026-12-05',
        description: 'سلفة موظف',
      },
      'سلفة موظف 300 ج.م',
    );
    approveAndExecuteProposal(db, {
      proposalId: pAdv.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    });

    const pRec = proposeAndAssertZeroLeakage(
      'custody.advance.recover',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        employee_name: 'موظف تجريبي',
        amount_piasters: 30000,
        operational_date: '2026-12-06',
        description: 'استرداد سلفة موظف',
      },
      'استرداد سلفة 300 ج.م',
    );
    approveAndExecuteProposal(db, {
      proposalId: pRec.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    });

    // 5. Reversal-only cancellations through proposal gate (normal + supplier_payment + fixed_asset)
    for (const txId of [revTxIds[0]!, supTx.tx_id, faTx.tx_id]) {
      const pCan = proposeAndAssertZeroLeakage(
        'custody.transaction.cancel',
        { tx_id: txId, cancel_reason: 'إلغاء عبر مقترح NexPilot' },
        `إلغاء حركة ${txId}`,
      );
      const canDone = approveAndExecuteProposal(db, {
        proposalId: pCan.proposal_id,
        approverUserId: actorId,
        approverPin: '1234',
        deviceId,
      });
      expect((canDone.execution_result as CustodyTransactionOutput).docstatus).toBe(2);
    }

    // 6. Owner creates dry-run proposals for accounting.openingBalance.set & custody.ownerFinancing.record (NO PIN in payload)
    const pOb = proposeAndAssertZeroLeakage(
      'accounting.openingBalance.set',
      {
        branch_id: branchId,
        account_id: 'acc_1020',
        amount_piasters: 500000,
        as_of_date: '2026-12-01',
        description: 'رصيد افتتاحي عبر NexPilot',
      },
      'ضبط رصيد افتتاحي للخزنة 5,000 ج.م',
    );
    const obExec = approveAndExecuteProposal(db, {
      proposalId: pOb.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    });
    expect(obExec.status).toBe('executed');

    const pOfin = proposeAndAssertZeroLeakage(
      'custody.ownerFinancing.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        direction: 'in',
        amount_piasters: 400000,
        operational_date: '2026-12-06',
        description: 'تمويل مالك عبر NexPilot',
      },
      'ضخ تمويل مالك 4,000 ج.م',
    );
    const ofinExec = approveAndExecuteProposal(db, {
      proposalId: pOfin.proposal_id,
      approverUserId: actorId,
      approverPin: '1234',
      deviceId,
    });
    expect(ofinExec.status).toBe('executed');
    expect(sumTrialBalanceVariance(db)).toBe(0);

    // Confirm zero plaintext PIN ever persisted in settings, audit_logs, or event_outbox
    const ofinSetting = db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(`nexpilot_proposal:${pOfin.proposal_id}`) as { value_json: string };
    expect(ofinSetting.value_json).not.toContain('1234');
    expect(ofinSetting.value_json).not.toContain('"owner_pin"');
    const pinAuditHit = db
      .prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE after_json LIKE '%\"owner_pin\"%' OR after_json LIKE '%\"approver_pin\"%' OR after_json LIKE '%\"pin_code\"%'")
      .get() as { c: number };
    expect(Number(pinAuditHit.c)).toBe(0);
    const pinOutboxHit = db
      .prepare("SELECT COUNT(*) AS c FROM event_outbox WHERE payload_json LIKE '%\"owner_pin\"%' OR payload_json LIKE '%\"approver_pin\"%'")
      .get() as { c: number };
    expect(Number(pinOutboxHit.c)).toBe(0);

    // P1-1 regression: passing plaintext PIN inside proposal payload must fail closed
    expect(() =>
      createDryRunProposal(db, {
        branchId,
        actionName: 'custody.ownerFinancing.record',
        payload: {
          branch_id: branchId,
          wallet_id: custodyWallet.wallet_id,
          direction: 'in',
          amount_piasters: 50000,
          operational_date: '2026-12-06',
          description: 'محاولة تمرير PIN في المقترح',
          owner_pin: '1234',
        },
        proposedByAgentId: 'opencode',
        summaryAr: 'محاولة مرفوضة لتمرير PIN',
        actorType: 'user',
        actorId,
        deviceId,
      }),
    ).toThrow(/OWNER_PIN_REQUIRED/);

    // 7. Flexible Owner Delegation Double-Lock (HTTP + ProposalGate)
    const pForAcc = proposeAndAssertZeroLeakage(
      'custody.revenue.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        revenue_source_id: revSrc.revenue_source_id,
        amount_piasters: 120000,
        operational_date: '2026-12-07',
        payment_method: 'cash',
        description: 'إيراد لاختبار التفويض المرن',
      },
      'إيراد 1,200 ج.م لاختبار التفويض',
    );

    // Login as accountant over HTTP
    const accLoginRes = await fetch(`${server.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: accountantId, pin_code: '7788', device_id: deviceId }),
    });
    expect(accLoginRes.status).toBe(200);
    const accCookie = accLoginRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    const accHeaders = { Cookie: accCookie, 'Content-Type': 'application/json' };

    // Before delegation: accountant denied on ProposalGate AND HTTP
    expect(() =>
      approveAndExecuteProposal(db, {
        proposalId: pForAcc.proposal_id,
        approverUserId: accountantId,
        approverPin: '7788',
        deviceId,
      }),
    ).toThrow(/APPROVER_ROLE_FORBIDDEN/);
    const deniedHttpBefore = await fetch(`${server.url}/api/proposals/approve`, {
      method: 'POST',
      headers: accHeaders,
      body: JSON.stringify({
        proposal_id: pForAcc.proposal_id,
        approver_user_id: accountantId,
        approver_pin: '7788',
      }),
    });
    expect(deniedHttpBefore.status).toBe(403);

    // Owner delegates nexpilot.proposal.approve + erp.payment.entry ONLY
    executeRegisteredAction(
      'core.permission.grant',
      { user_id: accountantId, permission_code: 'nexpilot.proposal.approve', notes: 'تجربة تفويض' },
      { ...ownerCtx, idempotencyKey: 'p14_t13_del_prop' },
    );
    executeRegisteredAction(
      'core.permission.grant',
      { user_id: accountantId, permission_code: 'erp.payment.entry', notes: 'تجربة تفويض' },
      { ...ownerCtx, idempotencyKey: 'p14_t13_del_pay' },
    );

    // Accountant appears in bootstrap.proposal_approver_user_ids and can approve custody.revenue.record with own PIN
    const bootRes = await fetch(`${server.url}/api/bootstrap?branch_id=${branchId}`, { headers: accHeaders });
    const bootJson = (await bootRes.json()) as { data?: { proposal_approver_user_ids?: string[] } };
    expect(bootJson.data?.proposal_approver_user_ids).toContain(accountantId);

    const accApprovedRev = await fetch(`${server.url}/api/proposals/approve`, {
      method: 'POST',
      headers: accHeaders,
      body: JSON.stringify({
        proposal_id: pForAcc.proposal_id,
        approver_user_id: accountantId,
        approver_pin: '7788',
      }),
    });
    expect(accApprovedRev.status).toBe(200);
    const revDoneJson = (await accApprovedRev.json()) as { proposal: { decided_by_user_id: string } };
    expect(revDoneJson.proposal.decided_by_user_id).toBe(accountantId);

    // Double-lock: accountant STILL DENIED on openingBalance.set & ownerFinancing.record!
    expect(() =>
      createDryRunProposal(db, {
        branchId,
        actionName: 'accounting.openingBalance.set',
        payload: {
          branch_id: branchId,
          account_id: 'acc_1020',
          amount_piasters: 100000,
          as_of_date: '2026-12-08',
        },
        proposedByAgentId: 'opencode',
        summaryAr: 'محاولة بدون تفويض رصيد افتتاحي',
        actorType: 'user',
        actorId: accountantId,
        deviceId,
      }),
    ).toThrow(/OWNER_PIN_REQUIRED|RBAC_DENIED/);

    expect(() =>
      createDryRunProposal(db, {
        branchId,
        actionName: 'custody.ownerFinancing.record',
        payload: {
          branch_id: branchId,
          wallet_id: custodyWallet.wallet_id,
          direction: 'in',
          amount_piasters: 100000,
          operational_date: '2026-12-08',
          description: 'محاولة بدون تفويض تمويل',
        },
        proposedByAgentId: 'opencode',
        summaryAr: 'محاولة بدون تفويض تمويل مالك',
        actorType: 'user',
        actorId: accountantId,
        deviceId,
      }),
    ).toThrow(/OWNER_PIN_REQUIRED|RBAC_DENIED/);

    // Owner ALSO grants read_and_propose + erp.opening.balance + erp.owner.financing -> accountant succeeds with own PIN ('7788')
    executeRegisteredAction(
      'nexpilot.policy.setUserAccess',
      { user_id: accountantId, access_level: 'read_and_propose' },
      { ...ownerCtx, idempotencyKey: 'p14_t13_pol_acc' },
    );
    executeRegisteredAction(
      'core.permission.grant',
      { user_id: accountantId, permission_code: 'erp.opening.balance', notes: 'تفويض أرصدة' },
      { ...ownerCtx, idempotencyKey: 'p14_t13_del_ob' },
    );
    executeRegisteredAction(
      'core.permission.grant',
      { user_id: accountantId, permission_code: 'erp.owner.financing', notes: 'تفويض تمويل' },
      { ...ownerCtx, idempotencyKey: 'p14_t13_del_of' },
    );

    const pAccOb = proposeAndAssertZeroLeakage(
      'accounting.openingBalance.set',
      {
        branch_id: branchId,
        account_id: 'acc_1020',
        amount_piasters: 75000,
        as_of_date: '2026-12-08',
        description: 'رصيد افتتاحي من محاسب مفوض',
      },
      'رصيد افتتاحي مفوض',
      accountantId,
    );
    const accObDone = approveAndExecuteProposal(db, {
      proposalId: pAccOb.proposal_id,
      approverUserId: accountantId,
      approverPin: '7788',
      deviceId,
    });
    expect(accObDone.decided_by_user_id).toBe(accountantId);

    const pAccOf = proposeAndAssertZeroLeakage(
      'custody.ownerFinancing.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        direction: 'in',
        amount_piasters: 60000,
        operational_date: '2026-12-08',
        description: 'تمويل مالك من محاسب مفوض',
      },
      'تمويل مالك مفوض',
      accountantId,
    );
    const accOfDone = approveAndExecuteProposal(db, {
      proposalId: pAccOf.proposal_id,
      approverUserId: accountantId,
      approverPin: '7788',
      deviceId,
    });
    expect(accOfDone.decided_by_user_id).toBe(accountantId);

    // Delegated user can also propose & approve custody.wallet.create with non-zero opening balance using own PIN
    const pAccWalOb = proposeAndAssertZeroLeakage(
      'custody.wallet.create',
      {
        branch_id: branchId,
        name: 'عهدة افتتاحية من محاسب مفوض',
        wallet_kind: 'personal_custody',
        allow_negative: true,
        opening_balance_piasters: -25000,
        opening_date: '2026-12-08',
      },
      'إنشاء عهدة برصيد افتتاحي مفوض',
      accountantId,
    );
    const accWalDone = approveAndExecuteProposal(db, {
      proposalId: pAccWalOb.proposal_id,
      approverUserId: accountantId,
      approverPin: '7788',
      deviceId,
    });
    expect((accWalDone.execution_result as CustodyWalletOutput).balance_piasters).toBe(-25000);
    expect(sumTrialBalanceVariance(db)).toBe(0);

    // P1-2 regression: cross-branch delegated non-owner denied on both approveAndExecuteProposal & rejectProposal
    db.prepare(
      `INSERT INTO branches (id, organization_id, code, name, is_active, is_local_server, created_at)
       VALUES ('branch_br2_t13', 'org_default', 'BR2T13', 'فرع ثاني للاختبار', 1, 0, '2026-12-01T00:00:00Z')`,
    ).run();
    const otherBranchWallet = executeRegisteredAction(
      'custody.wallet.create',
      { branch_id: 'branch_br2_t13', name: 'عهدة فرع 2', wallet_kind: 'personal_custody', allow_negative: true },
      { ...ownerCtx, branchId: 'branch_br2_t13', idempotencyKey: 'p14_t13_br2_wal' },
    ).data as CustodyWalletOutput;
    const otherBranchSrc = executeRegisteredAction(
      'custody.revenueSource.create',
      { branch_id: 'branch_br2_t13', name: 'مصدر فرع 2', source_kind: 'tickets' },
      { ...ownerCtx, branchId: 'branch_br2_t13', idempotencyKey: 'p14_t13_br2_src' },
    ).data as CustodyRevenueSourceOutput;
    const pOtherBranch = createDryRunProposal(db, {
      branchId: 'branch_br2_t13',
      actionName: 'custody.revenue.record',
      payload: {
        branch_id: 'branch_br2_t13',
        wallet_id: otherBranchWallet.wallet_id,
        revenue_source_id: otherBranchSrc.revenue_source_id,
        amount_piasters: 15000,
        operational_date: '2026-12-08',
        payment_method: 'cash',
        description: 'إيراد فرع 2',
      },
      proposedByAgentId: 'opencode',
      summaryAr: 'إيراد فرع آخر',
      actorType: 'user',
      actorId,
      deviceId,
    });
    expect(() =>
      approveAndExecuteProposal(db, {
        proposalId: pOtherBranch.proposal_id,
        approverUserId: accountantId,
        approverPin: '7788',
        deviceId,
      }),
    ).toThrow(/CROSS_BRANCH_DENIED/);
    expect(() =>
      rejectProposal(db, {
        proposalId: pOtherBranch.proposal_id,
        reviewerUserId: accountantId,
        reason: 'محاولة رفض عبر فرع آخر',
        deviceId,
      }),
    ).toThrow(/CROSS_BRANCH_DENIED/);

    // HTTP GET /api/proposals succeeds while delegated, POST /api/proposals/reject works
    const accListRes = await fetch(`${server.url}/api/proposals?branch_id=${branchId}`, { headers: accHeaders });
    expect(accListRes.status).toBe(200);
    const pToReject = proposeAndAssertZeroLeakage(
      'custody.revenue.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        revenue_source_id: revSrc.revenue_source_id,
        amount_piasters: 5000,
        operational_date: '2026-12-08',
        payment_method: 'cash',
        description: 'للرفض عبر HTTP',
      },
      'مقترح للرفض',
    );
    const accRejectRes = await fetch(`${server.url}/api/proposals/reject`, {
      method: 'POST',
      headers: accHeaders,
      body: JSON.stringify({ proposal_id: pToReject.proposal_id, reason: 'رفض من محاسب مفوض' }),
    });
    expect(accRejectRes.status).toBe(200);

    // Revoking nexpilot.proposal.approve blocks accountant immediately again
    executeRegisteredAction(
      'core.permission.revoke',
      { user_id: accountantId, permission_code: 'nexpilot.proposal.approve', notes: 'سحب تفويض' },
      { ...ownerCtx, idempotencyKey: 'p14_t13_rev_prop' },
    );
    const pAfterRevoke = proposeAndAssertZeroLeakage(
      'custody.revenue.record',
      {
        branch_id: branchId,
        wallet_id: custodyWallet.wallet_id,
        revenue_source_id: revSrc.revenue_source_id,
        amount_piasters: 10000,
        operational_date: '2026-12-09',
        payment_method: 'cash',
        description: 'بعد السحب',
      },
      'بعد سحب التفويض',
    );
    expect(() =>
      approveAndExecuteProposal(db, {
        proposalId: pAfterRevoke.proposal_id,
        approverUserId: accountantId,
        approverPin: '7788',
        deviceId,
      }),
    ).toThrow(/APPROVER_ROLE_FORBIDDEN/);

    // 8. External MCP & unattributed ai_agent remain strictly blocked on openingBalance.set & ownerFinancing.record
    const mcpAuth: McpTokenAuthResult = { authorized: true, source: 'static', allBranches: true };
    for (const blockedAction of ['accounting.openingBalance.set', 'custody.ownerFinancing.record']) {
      const mcpBlocked = handleMcpJsonRpcRequest(
        {
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: {
            name: 'nexpilot.proposal.create',
            arguments: { branch_id: branchId, action_name: blockedAction, payload: {} },
          },
        },
        { db, auth: mcpAuth },
      );
      expect(mcpBlocked?.error?.code).toBe(-32003);
    }

    expect(() =>
      createDryRunProposal(db, {
        branchId,
        actionName: 'custody.ownerFinancing.record',
        payload: {
          branch_id: branchId,
          wallet_id: custodyWallet.wallet_id,
          direction: 'in',
          amount_piasters: 5000,
          operational_date: '2026-12-09',
          description: 'unattributed ai',
        },
        proposedByAgentId: 'external_ai',
        summaryAr: 'محاولة غير منسوبة',
        actorType: 'ai_agent',
        actorId: undefined,
        deviceId,
      }),
    ).toThrow(/OWNER_PIN_REQUIRED|RBAC_DENIED/);
  });
});
