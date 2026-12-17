import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  executeRegisteredAction,
  hashPinOrPassword,
  listRegisteredActions,
  resolveBranchIdFromPayload,
} from '@nexcore/core';
import {
  ALL_TRIGGER_NAMES,
  REQUIRED_ACCOUNT_SYSTEM_ROLES,
  V26_SCHEMA_VERSION,
  applySchemaAndSeeds,
  applyV26CoreMigrations,
  openDatabase,
} from '@nexcore/database';
import {
  postBalancedJournalEntry,
  type AccountTreeNode,
  type AccountTreeOutput,
  type CostCenterCreateOutput,
  type CostCenterListOutput,
  type ExpenseAmendOutput,
  type ExpenseCancelOutput,
  type ExpenseRecordOutput,
  type ExpenseSubmitOutput,
  type FiscalYearCreateOutput,
  type FiscalYearListOutput,
  type JournalVoucherAmendOutput,
  type JournalVoucherCancelOutput,
  type JournalVoucherCreateOutput,
  type JournalVoucherSubmitOutput,
  type PartyStatementOutput,
  type PaymentEntryCancelOutput,
  type PaymentEntryRecordOutput,
  type PeriodClosingOutput,
  type PeriodReopenOutput,
  type ReportDailyProfitLossOutput,
} from '@nexcore/accounting';
import {
  computeStockVsGlParity,
  computeTransitParity,
  getWarehouseItemCost,
  postBalancedInventoryJournalEntry,
  type BranchSetupOutput,
  type PurchaseAmendOutput,
  type PurchaseCancelOutput,
  type PurchaseRecordWithGlOutput,
  type PurchaseSubmitOutput,
  type StockCountAmendOutput,
  type StockCountCancelOutput,
  type StockCountSubmitOutput,
  type StockReconcileOutput,
  type TransferAmendOutput,
  type TransferCancelOutput,
  type TransferConfirmReceiveOutput,
  type TransferDispatchOutput,
  type TransferSubmitOutput,
  type WarehouseCostListOutput,
} from '@nexcore/inventory';
import { computeShiftExpectedTotals } from '@nexcore/pos';
import {
  NexCorePluginHarness,
  type AgingReportOutput,
} from '@nexcore/plugin-harness';
import { seedFreshCompanyDatabase } from '../src/demo-seed.js';
import { startWebShellServer, type RunningWebShellServer } from '../src/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      } catch {
        // Best-effort cleanup on Windows SQLite WAL handle timing
      }
    }
  }
});

function createUser(
  db: DatabaseSync,
  params: { id: string; name: string; roleId: string; branchId?: string | null; pin?: string },
): string {
  const pinHash = hashPinOrPassword(params.pin ?? '1234');
  db.prepare(
    `INSERT OR REPLACE INTO users (
      id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at
    ) VALUES (?, 'org_default', ?, ?, ?, ?, 1, ?)`,
  ).run(
    params.id,
    params.branchId === undefined ? 'branch_br1' : params.branchId,
    params.name,
    pinHash,
    params.roleId,
    new Date().toISOString(),
  );
  return params.id;
}

function getTrialBalanceDelta(db: DatabaseSync, branchId?: string): {
  debits: number;
  credits: number;
  variance: number;
} {
  const row = (
    branchId
      ? db
          .prepare(
            `SELECT COALESCE(SUM(jl.debit_piasters), 0) AS d,
                    COALESCE(SUM(jl.credit_piasters), 0) AS c
             FROM journal_lines jl
             JOIN journal_entries je ON je.id = jl.journal_entry_id
             WHERE je.branch_id = ?`,
          )
          .get(branchId)
      : db
          .prepare(
            `SELECT COALESCE(SUM(debit_piasters), 0) AS d,
                    COALESCE(SUM(credit_piasters), 0) AS c
             FROM journal_lines`,
          )
          .get()
  ) as { d: number; c: number };
  const debits = Number(row.d);
  const credits = Number(row.c);
  return { debits, credits, variance: debits - credits };
}

function findTreeNode(roots: readonly AccountTreeNode[], id: string): AccountTreeNode | undefined {
  for (const node of roots) {
    if (node.id === id) {
      return node;
    }
    const nested = findTreeNode(node.children, id);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}

async function loginCookie(
  baseUrl: string,
  pinCode: string,
  userId?: string,
): Promise<{ status: number; cookie: string; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pin_code: pinCode,
      ...(userId ? { user_id: userId } : {}),
    }),
  });
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, cookie, body };
}

describe('Phase 13-Core — ERPNext-Aligned Accounting & Inventory Foundations (v2.6)', () => {
  it('[P13-T01] v2.6 forward-only additive migrations (user_version=3, idempotent, 16 triggers & 35 roles intact, legacy settings transfer migration) & Owner-First Delegatable Permissions', () => {
    const tmpDir = createTempDir('nexcore-p13-t01-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      applySchemaAndSeeds(db);

      // Seed a second warehouse & an item + a legacy settings stock_transfer:* entry before v2.6 upgrade
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO warehouses (id, branch_id, name, is_default_prep_warehouse, is_active, created_at)
         VALUES ('wh_legacy_dest', 'branch_br1', 'مخزن فرعي قديم', 0, 1, ?)`,
      ).run(nowIso);
      db.prepare(
        `INSERT INTO items (
          id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
          conversion_to_base, sale_price_piasters, avg_cost_milli_piasters, is_active, created_at
        ) VALUES ('item_leg_1', 'LEG-001', 'صنف قديم', 'cat_default', 'raw_ingredient', 'gram', 'kg', 1000, 0, 40000, 1, ?)`,
      ).run(nowIso);

      const legacyTransferId = 'trf_legacy_001';
      db.prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, 'branch_br1', ?, ?)`,
      ).run(
        `stock_transfer:${legacyTransferId}`,
        JSON.stringify({
          transfer_id: legacyTransferId,
          from_warehouse_id: 'wh_br1_main',
          from_branch_id: 'branch_br1',
          to_warehouse_id: 'wh_legacy_dest',
          to_branch_id: 'branch_br1',
          status: 'received',
          items: [
            {
              item_id: 'item_leg_1',
              dispatched_quantity_base_units: 1000,
              received_quantity_base_units: 1000,
              shortage_quantity_base_units: 0,
              unit_cost_milli_piasters: 40_000,
            },
          ],
          notes: 'Legacy JSON transfer',
          dispatched_by: 'user_owner_default',
          dispatched_at: nowIso,
          received_by: 'user_owner_default',
          received_at: nowIso,
        }),
        nowIso,
      );

      // Run forward-only v2.6 migration
      const firstRun = applyV26CoreMigrations(db);
      expect(firstRun.applied).toBe(true);
      expect(firstRun.toVersion).toBe(V26_SCHEMA_VERSION);
      expect(firstRun.toVersion).toBe(3);

      const userVersionRow = db.prepare('PRAGMA user_version;').get() as { user_version: number };
      expect(Number(userVersionRow.user_version)).toBe(3);

      // Idempotent re-run
      const secondRun = applyV26CoreMigrations(db);
      expect(secondRun.applied).toBe(false);
      expect(secondRun.toVersion).toBe(3);

      // All 16 baseline SQLite triggers remain intact
      const triggerRows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
        .all() as Array<{ name: string }>;
      const triggerSet = new Set(triggerRows.map((r) => r.name));
      expect(triggerRows.length).toBe(16);
      for (const expectedTrigger of ALL_TRIGGER_NAMES) {
        expect(triggerSet.has(expectedTrigger)).toBe(true);
      }

      // All 35 original system_role accounts remain active + new 1220 stock_in_transit
      const activeRolesRows = db
        .prepare('SELECT system_role FROM accounts WHERE system_role IS NOT NULL AND is_active = 1')
        .all() as Array<{ system_role: string }>;
      const activeRoleSet = new Set(activeRolesRows.map((r) => r.system_role));
      for (const reqRole of REQUIRED_ACCOUNT_SYSTEM_ROLES) {
        expect(activeRoleSet.has(reqRole)).toBe(true);
      }
      expect(activeRoleSet.has('stock_in_transit')).toBe(true);

      // Legacy settings transfer migrated cleanly into SQL stock_transfers + stock_transfer_lines
      const migratedHeader = db
        .prepare('SELECT id, status, docstatus, from_warehouse_id, to_warehouse_id FROM stock_transfers WHERE id = ?')
        .get(legacyTransferId) as
        | { id: string; status: string; docstatus: number; from_warehouse_id: string; to_warehouse_id: string }
        | undefined;
      expect(migratedHeader).toBeDefined();
      expect(migratedHeader?.status).toBe('received');
      expect(migratedHeader?.docstatus).toBe(1);
      const migratedLine = db
        .prepare('SELECT item_id, dispatched_quantity_base_units, dispatched_cost_piasters FROM stock_transfer_lines WHERE transfer_id = ?')
        .get(legacyTransferId) as
        | { item_id: string; dispatched_quantity_base_units: number; dispatched_cost_piasters: number }
        | undefined;
      expect(migratedLine?.item_id).toBe('item_leg_1');
      expect(Number(migratedLine?.dispatched_quantity_base_units)).toBe(1000);
      expect(Number(migratedLine?.dispatched_cost_piasters)).toBe(40_000);

      // Owner-First Delegatable Permissions (grant / revoke / listDelegated)
      const accountantId = createUser(db, {
        id: 'user_acc_p13',
        name: 'محاسب الاختبار',
        roleId: 'role_accountant',
      });
      const aiUserId = createUser(db, {
        id: 'user_ai_p13',
        name: 'وكيل ذكاء اصطناعي',
        roleId: 'role_ai_agent',
      });

      // Non-owner accountant is denied erp.coa.manage by default -> OWNER_OR_DELEGATION_REQUIRED
      expect(() =>
        executeRegisteredAction(
          'accounting.account.create',
          {
            code: '6091',
            name: 'مصروف اختبار محاسب',
            parent_account_id: 'acc_grp_6000',
            is_group: 0,
          },
          { db, actorType: 'user', actorId: accountantId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/OWNER_OR_DELEGATION_REQUIRED/);

      // ai_agent CANNOT receive write delegations
      expect(() =>
        executeRegisteredAction(
          'core.permission.grant',
          {
            user_id: aiUserId,
            permission_code: 'erp.coa.manage',
            notes: 'Should be rejected',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/CANNOT_DELEGATE_TO_AI_AGENT/);

      // Non-owner cannot grant permissions
      expect(() =>
        executeRegisteredAction(
          'core.permission.grant',
          {
            user_id: accountantId,
            permission_code: 'erp.coa.manage',
          },
          { db, actorType: 'user', actorId: accountantId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/RBAC_DENIED|OWNER_ONLY/);

      // Owner grants erp.coa.manage to accountant
      const grantRes = executeRegisteredAction(
        'core.permission.grant',
        {
          user_id: accountantId,
          permission_code: 'erp.coa.manage',
          notes: 'Delegated COA creation to senior accountant',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { active: boolean; permission_code: string };
      expect(grantRes.active).toBe(true);
      expect(grantRes.permission_code).toBe('erp.coa.manage');

      const listedActive = executeRegisteredAction(
        'core.permission.listDelegated',
        { user_id: accountantId },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { capabilities: string[]; delegations: Array<{ permission_code: string; active: boolean }> };
      expect(listedActive.capabilities).toContain('erp.coa.manage');
      expect(listedActive.delegations.some((d) => d.permission_code === 'erp.coa.manage' && d.active)).toBe(true);

      // Now accountant succeeds immediately!
      const createdByAccountant = executeRegisteredAction(
        'accounting.account.create',
        {
          code: '6091',
          name: 'مصروف اختبار محاسب',
          parent_account_id: 'acc_grp_6000',
          is_group: 0,
        },
        { db, actorType: 'user', actorId: accountantId, deviceId: 'device_srv_br1' },
      ).data as { code: string; parent_account_id: string };
      expect(createdByAccountant.code).toBe('6091');
      expect(createdByAccountant.parent_account_id).toBe('acc_grp_6000');

      // Owner revokes capability -> accountant denied again immediately
      const revokeRes = executeRegisteredAction(
        'core.permission.revoke',
        {
          user_id: accountantId,
          permission_code: 'erp.coa.manage',
          notes: 'Task completed',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { active: boolean };
      expect(revokeRes.active).toBe(false);

      expect(() =>
        executeRegisteredAction(
          'accounting.account.create',
          {
            code: '6092',
            name: 'مصروف مرفوض بعد السحب',
            parent_account_id: 'acc_grp_6000',
            is_group: 0,
          },
          { db, actorType: 'user', actorId: accountantId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/OWNER_OR_DELEGATION_REQUIRED/);
    } finally {
      db.close();
    }
  });

  it('[P13-T02] COA Hierarchy (parent_account_id, is_group, 1220 stock_in_transit): validates parent group & type, blocks posting to group accounts, and rolls up leaf balances accurately', () => {
    const tmpDir = createTempDir('nexcore-p13-t02-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      seedFreshCompanyDatabase(db);
      const today = new Date().toISOString().slice(0, 10);

      // 1. Reject creating child under a leaf account (is_group = 0)
      expect(() =>
        executeRegisteredAction(
          'accounting.account.create',
          {
            code: '1021',
            name: 'خزنة تحت حساب ورقي',
            parent_account_id: 'acc_1020',
            is_group: 0,
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/PARENT_ACCOUNT_NOT_GROUP/);

      // 2. Reject account_type mismatch with parent group
      expect(() =>
        executeRegisteredAction(
          'accounting.account.create',
          {
            code: '1099',
            name: 'حساب نوع مخالف',
            account_type: 'expense',
            parent_account_id: 'acc_grp_1001',
            is_group: 0,
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/ACCOUNT_TYPE_MISMATCH/);

      // 3. Valid custom leaf account under group 1001
      const bankAcc = executeRegisteredAction(
        'accounting.account.create',
        {
          code: '1060',
          name: 'حساب بنكي تجاري CIB',
          account_type: 'asset',
          parent_account_id: 'acc_grp_1001',
          is_group: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { account_id: string; code: string; is_group: number };
      expect(bankAcc.code).toBe('1060');
      expect(bankAcc.is_group).toBe(0);

      // 4. Both postBalancedJournalEntry & postBalancedInventoryJournalEntry MUST reject group accounts
      expect(() =>
        postBalancedJournalEntry(db, {
          branchId: 'branch_br1',
          entryDate: today,
          description: 'Invalid direct group posting (accounting)',
          referenceType: 'test_group_block',
          referenceId: 'test_1',
          idempotencyKey: 'test_grp_block_1',
          createdBy: 'user_owner_default',
          lines: [
            { account_id: 'acc_grp_1001', debit_piasters: 10_000, credit_piasters: 0 },
            { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 10_000 },
          ],
        }),
      ).toThrow(/GROUP_ACCOUNT_POSTING_FORBIDDEN/);

      expect(() =>
        postBalancedInventoryJournalEntry(db, {
          branchId: 'branch_br1',
          entryDate: today,
          description: 'Invalid direct group posting (inventory)',
          referenceType: 'test_group_block_inv',
          referenceId: 'test_2',
          idempotencyKey: 'test_grp_block_2',
          createdBy: 'user_owner_default',
          lines: [
            { account_id: 'acc_grp_1200', debit_piasters: 10_000, credit_piasters: 0 },
            { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 10_000 },
          ],
        }),
      ).toThrow(/GROUP_ACCOUNT_POSTING_FORBIDDEN/);

      // 5. Post balanced leaf entries and verify exact tree roll-up
      postBalancedJournalEntry(db, {
        branchId: 'branch_br1',
        entryDate: today,
        description: 'Capital injection into Safe & Bank',
        referenceType: 'opening_balance',
        referenceId: 'ob_1',
        idempotencyKey: 'p13_t02_je_1',
        createdBy: 'user_owner_default',
        lines: [
          { account_id: 'acc_1020', debit_piasters: 300_000, credit_piasters: 0 },
          { account_id: bankAcc.account_id, debit_piasters: 200_000, credit_piasters: 0 },
          { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 500_000 },
        ],
      });

      const tree = executeRegisteredAction(
        'accounting.account.tree',
        { branch_id: 'branch_br1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as AccountTreeOutput;

      expect(tree.is_balanced).toBe(true);
      expect(tree.total_debit_piasters).toBe(500_000);
      expect(tree.total_credit_piasters).toBe(500_000);

      const grp1001 = findTreeNode(tree.roots, 'acc_grp_1001');
      const grp1000 = findTreeNode(tree.roots, 'acc_grp_1000');
      const acc1220 = findTreeNode(tree.roots, 'acc_1220');
      const grp3000 = findTreeNode(tree.roots, 'acc_grp_3000');

      expect(grp1001?.is_group).toBe(1);
      expect(grp1001?.net_balance_piasters).toBe(500_000);
      expect(grp1000?.net_balance_piasters).toBe(500_000);
      expect(grp3000?.net_balance_piasters).toBe(500_000);
      expect(acc1220?.code).toBe('1220');
      expect(acc1220?.system_role).toBe('stock_in_transit');
      expect(acc1220?.parent_account_id).toBe('acc_grp_1200');
    } finally {
      db.close();
    }
  });

  it('[P13-T03] Cost Centers (auto branch default cc_<branch>, auto-provision in inventory.branch.setup, silent auto-fill on journal_lines, explicit override, P&L filtering)', () => {
    const tmpDir = createTempDir('nexcore-p13-t03-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      seedFreshCompanyDatabase(db);
      const today = new Date().toISOString().slice(0, 10);

      // 1. Default cost center cc_branch_br1 exists automatically
      const listBefore = executeRegisteredAction(
        'accounting.costCenter.list',
        { branch_id: 'branch_br1', include_groups: false },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as CostCenterListOutput;
      expect(listBefore.cost_centers.some((c) => c.id === 'cc_branch_br1' && c.is_default === 1)).toBe(true);

      // 2. inventory.branch.setup auto-provisions default cost center for new branch
      const newBranch = executeRegisteredAction(
        'inventory.branch.setup',
        {
          code: 'BR-ALEX',
          name: 'فرع الإسكندرية',
          warehouse_name: 'مخزن الإسكندرية',
          preset: 'retail',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as BranchSetupOutput;
      expect(newBranch.cost_center_id).toBe(`cc_${newBranch.branch_id}`);

      const alexCcRow = db
        .prepare('SELECT id, branch_id, is_default, is_active FROM cost_centers WHERE id = ?')
        .get(`cc_${newBranch.branch_id}`) as
        | { id: string; branch_id: string; is_default: number; is_active: number }
        | undefined;
      expect(alexCcRow?.branch_id).toBe(newBranch.branch_id);
      expect(alexCcRow?.is_default).toBe(1);

      // 3. Create custom cost center for Marketing under branch_br1
      const marketingCc = executeRegisteredAction(
        'accounting.costCenter.create',
        {
          code: 'CC-MKT-BR1',
          name: 'تسويق الفرع الرئيسي',
          branch_id: 'branch_br1',
          is_group: 0,
          is_default: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as CostCenterCreateOutput;
      expect(marketingCc.cost_center_id).toBeTruthy();

      // Seed safe cash + open shift for expense
      executeRegisteredAction(
        'accounting.openingBalance.set',
        {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 500_000,
          as_of_date: today,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      const shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_owner_default',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 50_000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { shift_id: string };

      // 4. Post revenue JV WITHOUT cost_center_id -> silently auto-fills cc_branch_br1
      const defaultRevJv = executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: 'branch_br1',
          entry_date: today,
          description: 'إيراد بمركز التكلفة الافتراضي للفرع',
          lines: [
            { account_id: 'acc_1020', debit_piasters: 100_000, credit_piasters: 0 },
            { account_id: 'acc_4010', debit_piasters: 0, credit_piasters: 100_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherCreateOutput;

      const autoFilledLines = db
        .prepare('SELECT cost_center_id FROM journal_lines WHERE journal_entry_id = ?')
        .all(defaultRevJv.posted_journal_entry_id ?? '') as Array<{ cost_center_id: string | null }>;
      expect(autoFilledLines.length).toBe(2);
      expect(autoFilledLines.every((l) => l.cost_center_id === 'cc_branch_br1')).toBe(true);

      // 5. Record expense WITH explicit Marketing cost center (25,000 piasters = 250 EGP)
      const mktExp = executeRegisteredAction(
        'accounting.expense.record',
        {
          branch_id: 'branch_br1',
          shift_id: shift.shift_id,
          category_id: 'expcat_maint',
          amount_piasters: 25_000,
          paid_from_account_role: 'main_safe',
          cost_center_id: marketingCc.cost_center_id,
          entry_date: today,
          notes: 'حملة إعلانية محددة لمركز التسويق',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ExpenseRecordOutput;
      expect(mktExp.cost_center_id).toBe(marketingCc.cost_center_id);

      // Record default cost center expense (10,000 piasters = 100 EGP)
      executeRegisteredAction(
        'accounting.expense.record',
        {
          branch_id: 'branch_br1',
          shift_id: shift.shift_id,
          category_id: 'expcat_maint',
          amount_piasters: 10_000,
          paid_from_account_role: 'main_safe',
          entry_date: today,
          notes: 'صيانة مركز الفرع الافتراضي',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // 6. Verify P&L filtered by each cost center vs combined branch total
      const pnlAll = executeRegisteredAction(
        'accounting.reports.pnl',
        { branch_id: 'branch_br1', from_date: today, to_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ReportDailyProfitLossOutput;
      expect(pnlAll.total_revenue_piasters).toBe(100_000);
      expect(pnlAll.total_expense_piasters).toBe(35_000);
      expect(pnlAll.net_profit_piasters).toBe(65_000);

      const pnlDefault = executeRegisteredAction(
        'accounting.reports.pnl',
        { branch_id: 'branch_br1', from_date: today, to_date: today, cost_center_id: 'cc_branch_br1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ReportDailyProfitLossOutput;
      expect(pnlDefault.total_revenue_piasters).toBe(100_000);
      expect(pnlDefault.total_expense_piasters).toBe(10_000);
      expect(pnlDefault.net_profit_piasters).toBe(90_000);

      const pnlMkt = executeRegisteredAction(
        'accounting.reports.pnl',
        {
          branch_id: 'branch_br1',
          from_date: today,
          to_date: today,
          cost_center_id: marketingCc.cost_center_id,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ReportDailyProfitLossOutput;
      expect(pnlMkt.total_revenue_piasters).toBe(0);
      expect(pnlMkt.total_expense_piasters).toBe(25_000);
      expect(pnlMkt.net_profit_piasters).toBe(-25_000);
    } finally {
      db.close();
    }
  });

  it('[P13-T04] Full ERPNext Document Lifecycle (docstatus 0/1/2 + amended_from) with Immutable Reversals across all 5 document types + paid-invoice guard + closed-period cancel block', () => {
    const tmpDir = createTempDir('nexcore-p13-t04-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      seedFreshCompanyDatabase(db);
      const today = new Date().toISOString().slice(0, 10);
      const prevYear = Number.parseInt(today.slice(0, 4), 10) - 1;
      const closedDate = `${String(prevYear)}-06-15`;

      const assertZeroParity = (): void => {
        const tb = getTrialBalanceDelta(db, 'branch_br1');
        expect(tb.variance).toBe(0);
        const stockParity = computeStockVsGlParity(db, { branchId: 'branch_br1' });
        expect(stockParity.variance_piasters).toBe(0);
      };

      // Seed safe, item, supplier, second warehouse, shift
      executeRegisteredAction(
        'accounting.openingBalance.set',
        { branch_id: 'branch_br1', account_id: 'acc_1020', amount_piasters: 1_000_000, as_of_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      const item = executeRegisteredAction(
        'inventory.item.create',
        {
          sku: 'LC-COFFEE-01',
          name: 'بن اختبار دورة المستند',
          category_id: 'cat_default',
          item_type: 'raw_ingredient',
          base_unit: 'piece',
          purchase_unit_name: 'kg',
          conversion_to_base: 100,
          avg_cost_milli_piasters: 400_000,
          sale_price_piasters: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { id: string };

      const supplier = executeRegisteredAction(
        'inventory.supplier.create',
        { name: 'مورد دورة المستندات', phone: '01011112222' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { id: string };

      const wh2 = executeRegisteredAction(
        'inventory.warehouse.create',
        { branch_id: 'branch_br1', name: 'مخزن اختبار التحويل' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { warehouse_id: string };

      const shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_owner_default',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 50_000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { shift_id: string };

      // -----------------------------------------------------------------
      // 1. Purchase Invoice: Draft -> Submit -> Cancel -> Amend -> Submit
      // -----------------------------------------------------------------
      const draftPur = executeRegisteredAction(
        'inventory.purchase.recordWithGl',
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_br1_main',
          supplier_id: supplier.id,
          invoice_number: 'LC-PUR-001',
          invoice_date: today,
          save_as_draft: true,
          lines: [
            {
              item_id: item.id,
              purchase_qty: 5,
              quantity_base_units: 500,
              unit_cost_milli_piasters: 400_000,
              line_net_piasters: 200_000,
              line_vat_piasters: 28_000,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PurchaseRecordWithGlOutput;
      expect(draftPur.docstatus).toBe(0);
      expect(draftPur.journal_entry_id).toBeNull();
      assertZeroParity();

      const subPur = executeRegisteredAction(
        'inventory.purchase.submit',
        { purchase_invoice_id: draftPur.purchase_invoice_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PurchaseSubmitOutput;
      expect(subPur.docstatus).toBe(1);
      expect(subPur.journal_entry_id).toBeTruthy();
      expect(subPur.movement_ids.length).toBe(1);
      assertZeroParity();

      const canPur = executeRegisteredAction(
        'inventory.purchase.cancel',
        {
          purchase_invoice_id: subPur.purchase_invoice_id,
          cancel_reason: 'كمية غير مطابقة',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PurchaseCancelOutput;
      expect(canPur.docstatus).toBe(2);
      expect(canPur.reversal_journal_entry_id).toBeTruthy();
      expect(canPur.reversed_movement_ids.length).toBe(1);

      const voidMov = db
        .prepare('SELECT void_of_movement_id FROM stock_movements WHERE id = ?')
        .get(canPur.reversed_movement_ids[0]!) as { void_of_movement_id: string | null };
      expect(voidMov.void_of_movement_id).toBe(subPur.movement_ids[0]);
      assertZeroParity();

      const amendPur = executeRegisteredAction(
        'inventory.purchase.amend',
        {
          purchase_invoice_id: canPur.purchase_invoice_id,
          lines: [
            {
              item_id: item.id,
              purchase_qty: 6,
              quantity_base_units: 600,
              unit_cost_milli_piasters: 400_000,
              line_net_piasters: 240_000,
              line_vat_piasters: 33_600,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PurchaseAmendOutput;
      expect(amendPur.docstatus).toBe(0);
      expect(amendPur.amended_from).toBe(canPur.purchase_invoice_id);

      const amendPurSub = executeRegisteredAction(
        'inventory.purchase.submit',
        { purchase_invoice_id: amendPur.purchase_invoice_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PurchaseSubmitOutput;
      expect(amendPurSub.docstatus).toBe(1);
      assertZeroParity();

      // Verify cancelling a partially-paid purchase invoice is BLOCKED
      executeRegisteredAction(
        'accounting.paymentEntry.create',
        {
          branch_id: 'branch_br1',
          payment_type: 'pay',
          party_type: 'supplier',
          party_id: supplier.id,
          payment_account_role: 'main_safe',
          paid_amount_piasters: 50_000,
          posting_date: today,
          references: [
            {
              reference_type: 'purchase_invoice',
              reference_id: amendPurSub.purchase_invoice_id,
              allocated_piasters: 50_000,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      expect(() =>
        executeRegisteredAction(
          'inventory.purchase.cancel',
          {
            purchase_invoice_id: amendPurSub.purchase_invoice_id,
            cancel_reason: 'Should fail because partially paid',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/PURCHASE_HAS_ACTIVE_PAYMENTS/);

      // -----------------------------------------------------------------
      // 2. Expense: Draft -> Submit -> Cancel -> Amend -> Submit
      // -----------------------------------------------------------------
      const draftExp = executeRegisteredAction(
        'accounting.expense.record',
        {
          branch_id: 'branch_br1',
          shift_id: shift.shift_id,
          category_id: 'expcat_maint',
          amount_piasters: 12_000,
          paid_from_account_role: 'cash_drawer',
          entry_date: today,
          save_as_draft: true,
          notes: 'مسودة مصروف صيانة',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ExpenseRecordOutput;
      expect(draftExp.docstatus).toBe(0);
      expect(draftExp.journal_entry_id).toBeNull();
      // Draft cash_drawer expense MUST NOT deduct from expected shift cash or fail outbox reconciliation
      expect(computeShiftExpectedTotals(db, shift.shift_id).drawer_expenses_piasters).toBe(0);
      const reconcileWithDraft = executeRegisteredAction(
        'accounting.reconcile.outbox',
        { branch_id: 'branch_br1', shift_id: shift.shift_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { unposted_expenses_count: number };
      expect(reconcileWithDraft.unposted_expenses_count).toBe(0);

      const subExp = executeRegisteredAction(
        'accounting.expense.submit',
        { expense_id: draftExp.expense_id, entry_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ExpenseSubmitOutput;
      expect(subExp.docstatus).toBe(1);
      expect(subExp.journal_entry_id).toBeTruthy();
      expect(computeShiftExpectedTotals(db, shift.shift_id).drawer_expenses_piasters).toBe(12_000);
      assertZeroParity();

      const canExp = executeRegisteredAction(
        'accounting.expense.cancel',
        { expense_id: subExp.expense_id, cancel_reason: 'تصحيح قيمة المصروف' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ExpenseCancelOutput;
      expect(canExp.docstatus).toBe(2);
      expect(canExp.reversal_journal_entry_id).toBeTruthy();
      // Cancelled cash_drawer expense MUST NOT remain deducted from expected shift cash
      expect(computeShiftExpectedTotals(db, shift.shift_id).drawer_expenses_piasters).toBe(0);
      assertZeroParity();

      const amendExp = executeRegisteredAction(
        'accounting.expense.amend',
        { expense_id: canExp.expense_id, amount_piasters: 15_000 },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ExpenseAmendOutput;
      expect(amendExp.docstatus).toBe(0);
      expect(amendExp.amended_from).toBe(canExp.expense_id);

      const amendExpSub = executeRegisteredAction(
        'accounting.expense.submit',
        { expense_id: amendExp.expense_id, entry_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as ExpenseSubmitOutput;
      expect(amendExpSub.docstatus).toBe(1);
      assertZeroParity();

      // -----------------------------------------------------------------
      // 3. Stock Count: Draft -> Submit -> Cancel -> Amend -> Submit
      // -----------------------------------------------------------------
      // Current stock in wh_br1_main = 600 base units
      const draftCount = executeRegisteredAction(
        'inventory.stock.reconcile',
        {
          warehouse_id: 'wh_br1_main',
          counted_lines: [{ item_id: item.id, counted_qty_base_units: 550 }],
          approved_by_user_id: 'user_owner_default',
          as_of_date: today,
          save_as_draft: true,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as StockReconcileOutput;
      expect(draftCount.docstatus).toBe(0);
      expect(draftCount.journal_entry_id).toBeNull();

      const subCount = executeRegisteredAction(
        'inventory.stockCount.submit',
        { stock_count_id: draftCount.stock_count_id, as_of_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as StockCountSubmitOutput;
      expect(subCount.docstatus).toBe(1);
      expect(subCount.journal_entry_id).toBeTruthy();
      assertZeroParity();

      const canCount = executeRegisteredAction(
        'inventory.stockCount.cancel',
        { stock_count_id: subCount.stock_count_id, cancel_reason: 'إعادة عد المخزن' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as StockCountCancelOutput;
      expect(canCount.docstatus).toBe(2);
      expect(canCount.reversal_journal_entry_id).toBeTruthy();
      expect(canCount.reversed_movement_ids.length).toBe(1);
      assertZeroParity();

      const amendCount = executeRegisteredAction(
        'inventory.stockCount.amend',
        {
          stock_count_id: canCount.stock_count_id,
          counted_lines: [{ item_id: item.id, counted_qty_base_units: 580 }],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as StockCountAmendOutput;
      expect(amendCount.docstatus).toBe(0);
      expect(amendCount.amended_from).toBe(canCount.stock_count_id);

      const amendCountSub = executeRegisteredAction(
        'inventory.stockCount.submit',
        { stock_count_id: amendCount.stock_count_id, as_of_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as StockCountSubmitOutput;
      expect(amendCountSub.docstatus).toBe(1);
      assertZeroParity();

      // -----------------------------------------------------------------
      // 4. Manual Journal Voucher: Draft -> Submit -> Cancel -> Amend -> Submit
      // -----------------------------------------------------------------
      const draftJv = executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: 'branch_br1',
          entry_date: today,
          description: 'قيد تسوية يدوي مسودة',
          save_as_draft: true,
          lines: [
            { account_id: 'acc_6020', debit_piasters: 8_000, credit_piasters: 0 },
            { account_id: 'acc_1020', debit_piasters: 0, credit_piasters: 8_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherCreateOutput;
      expect(draftJv.docstatus).toBe(0);
      expect(draftJv.posted_journal_entry_id).toBeNull();

      const subJv = executeRegisteredAction(
        'accounting.journalVoucher.submit',
        { journal_voucher_id: draftJv.journal_voucher_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherSubmitOutput;
      expect(subJv.docstatus).toBe(1);
      expect(subJv.posted_journal_entry_id).toBeTruthy();
      assertZeroParity();

      const canJv = executeRegisteredAction(
        'accounting.journalVoucher.cancel',
        { journal_voucher_id: subJv.journal_voucher_id, cancel_reason: 'تعديل المبلغ' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherCancelOutput;
      expect(canJv.docstatus).toBe(2);
      expect(canJv.reversal_journal_entry_id).toBeTruthy();

      // Verify original journal_entries row is untouched (append-only!) and reversal links to it
      const revJeRow = db
        .prepare('SELECT reversal_of_entry_id FROM journal_entries WHERE id = ?')
        .get(canJv.reversal_journal_entry_id) as { reversal_of_entry_id: string | null };
      expect(revJeRow.reversal_of_entry_id).toBe(subJv.posted_journal_entry_id);
      assertZeroParity();

      const amendJv = executeRegisteredAction(
        'accounting.journalVoucher.amend',
        {
          journal_voucher_id: canJv.journal_voucher_id,
          lines: [
            { account_id: 'acc_6020', debit_piasters: 9_000, credit_piasters: 0 },
            { account_id: 'acc_1020', debit_piasters: 0, credit_piasters: 9_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherAmendOutput;
      expect(amendJv.docstatus).toBe(0);
      expect(amendJv.amended_from).toBe(canJv.journal_voucher_id);

      const amendJvSub = executeRegisteredAction(
        'accounting.journalVoucher.submit',
        { journal_voucher_id: amendJv.journal_voucher_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherSubmitOutput;
      expect(amendJvSub.docstatus).toBe(1);
      assertZeroParity();

      // -----------------------------------------------------------------
      // 5. Stock Transfer: Draft -> Submit -> Cancel while in_transit -> Amend -> Submit
      // -----------------------------------------------------------------
      const draftTrf = executeRegisteredAction(
        'inventory.transfer.dispatch',
        {
          from_warehouse_id: 'wh_br1_main',
          to_warehouse_id: wh2.warehouse_id,
          items: [{ item_id: item.id, quantity_base_units: 100 }],
          save_as_draft: true,
          notes: 'مسودة تحويل مخزني',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as TransferDispatchOutput;
      expect(draftTrf.docstatus).toBe(0);
      expect(draftTrf.status).toBe('draft');
      expect(draftTrf.dispatch_journal_entry_id).toBeNull();

      const subTrf = executeRegisteredAction(
        'inventory.transfer.submit',
        { transfer_id: draftTrf.transfer_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as TransferSubmitOutput;
      expect(subTrf.docstatus).toBe(1);
      expect(subTrf.status).toBe('in_transit');
      expect(subTrf.dispatch_journal_entry_id).toBeTruthy();
      expect(computeTransitParity(db, { branchId: 'branch_br1' }).variance_piasters).toBe(0);
      assertZeroParity();

      const canTrf = executeRegisteredAction(
        'inventory.transfer.cancel',
        { transfer_id: subTrf.transfer_id, cancel_reason: 'إلغاء قبل خروج السيارة' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as TransferCancelOutput;
      expect(canTrf.docstatus).toBe(2);
      expect(canTrf.status).toBe('cancelled');
      expect(canTrf.cancel_journal_entry_id).toBeTruthy();
      expect(computeTransitParity(db, { branchId: 'branch_br1' }).gl_stock_in_transit_piasters).toBe(0);
      assertZeroParity();

      const amendTrf = executeRegisteredAction(
        'inventory.transfer.amend',
        {
          transfer_id: canTrf.transfer_id,
          items: [{ item_id: item.id, quantity_base_units: 50 }],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as TransferAmendOutput;
      expect(amendTrf.docstatus).toBe(0);
      expect(amendTrf.amended_from).toBe(canTrf.transfer_id);

      const amendTrfSub = executeRegisteredAction(
        'inventory.transfer.submit',
        { transfer_id: amendTrf.transfer_id },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as TransferSubmitOutput;
      expect(amendTrfSub.docstatus).toBe(1);
      expect(amendTrfSub.status).toBe('in_transit');
      expect(computeTransitParity(db, { branchId: 'branch_br1' }).variance_piasters).toBe(0);
      assertZeroParity();

      // -----------------------------------------------------------------
      // 6. Verify cancelling a document inside a CLOSED accounting period is REJECTED
      // -----------------------------------------------------------------
      const closedPeriodJv = executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: 'branch_br1',
          entry_date: closedDate,
          description: 'قيد في فترة قديمة سيتم إقفالها',
          lines: [
            { account_id: 'acc_6030', debit_piasters: 5_000, credit_piasters: 0 },
            { account_id: 'acc_1020', debit_piasters: 0, credit_piasters: 5_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherCreateOutput;

      executeRegisteredAction(
        'accounting.period.close',
        {
          branch_id: 'branch_br1',
          year: prevYear,
          month: 6,
          closed_by_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      expect(() =>
        executeRegisteredAction(
          'accounting.journalVoucher.cancel',
          {
            journal_voucher_id: closedPeriodJv.journal_voucher_id,
            cancel_reason: 'Should fail because period is closed',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/PERIOD_CLOSED/);
    } finally {
      db.close();
    }
  });

  it('[P13-T05] Credit Sales/Purchases & AR/AP Payment Allocations (multi-invoice allocation, unallocated advance, over-allocation block, cancellation restore, 0-variance Party Statement & Aging)', () => {
    const tmpDir = createTempDir('nexcore-p13-t05-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      seedFreshCompanyDatabase(db);
      const today = new Date().toISOString().slice(0, 10);

      const cashierId = createUser(db, {
        id: 'user_cashier_p13',
        name: 'كاشير اختبار الآجل',
        roleId: 'role_cashier',
      });

      // Seed safe cash, item, customer, supplier, shift
      executeRegisteredAction(
        'accounting.openingBalance.set',
        { branch_id: 'branch_br1', account_id: 'acc_1020', amount_piasters: 2_000_000, as_of_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      const retailItem = executeRegisteredAction(
        'inventory.item.create',
        {
          sku: 'AR-ITEM-01',
          name: 'صنف مبيعات آجل',
          category_id: 'cat_default',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          avg_cost_milli_piasters: 50_000,
          sale_price_piasters: 11_400, // 114.00 EGP inclusive
          vat_applicable: 1,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { id: string };

      executeRegisteredAction(
        'inventory.stock.opening',
        {
          warehouse_id: 'wh_br1_main',
          item_id: retailItem.id,
          qty_base_units: 50,
          unit_cost_milli_piasters: 50_000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      const supplier = executeRegisteredAction(
        'inventory.supplier.create',
        { name: 'مورد ذمم متعددة', phone: '01033334444' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { id: string };

      const customer = executeRegisteredAction(
        'crm.customer.upsert',
        { branch_id: 'branch_br1', name: 'عميل آجل مسجل', phone: '01055556666' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { customer_id: string };

      const shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: cashierId,
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 50_000,
        },
        { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
      ).data as { shift_id: string };

      // 1. Credit Sale blocked for anonymous customer -> CREDIT_SALE_REQUIRES_CUSTOMER
      const anonOrder = executeRegisteredAction(
        'pos.order.create',
        { branch_id: 'branch_br1', shift_id: shift.shift_id, order_type: 'takeaway' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { order_id: string };
      executeRegisteredAction(
        'pos.order.addItems',
        { order_id: anonOrder.order_id, items: [{ item_id: retailItem.id, quantity: 1 }] },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(() =>
        executeRegisteredAction(
          'pos.order.payAndComplete',
          { order_id: anonOrder.order_id, allow_credit_sale: true, payments: [] },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/CREDIT_SALE_REQUIRES_CUSTOMER/);

      // 2. Credit Sale blocked for un-delegated cashier -> OWNER_OR_DELEGATION_REQUIRED
      const custOrder1 = executeRegisteredAction(
        'pos.order.create',
        {
          branch_id: 'branch_br1',
          shift_id: shift.shift_id,
          order_type: 'takeaway',
          customer_id: customer.customer_id,
        },
        { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
      ).data as { order_id: string };
      executeRegisteredAction(
        'pos.order.addItems',
        { order_id: custOrder1.order_id, items: [{ item_id: retailItem.id, quantity: 2 }] },
        { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
      );
      expect(() =>
        executeRegisteredAction(
          'pos.order.payAndComplete',
          { order_id: custOrder1.order_id, allow_credit_sale: true, payments: [] },
          { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/OWNER_OR_DELEGATION_REQUIRED/);

      // Delegate erp.credit.sale to cashier -> now succeeds posting DR 1140 (22,800 piasters)
      executeRegisteredAction(
        'core.permission.grant',
        { user_id: cashierId, permission_code: 'erp.credit.sale' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      const creditPay1 = executeRegisteredAction(
        'pos.order.payAndComplete',
        { order_id: custOrder1.order_id, allow_credit_sale: true, payments: [] },
        { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
      ).data as { status: string; amount_due_piasters: number };
      expect(creditPay1.status).toBe('partially_paid');
      expect(creditPay1.amount_due_piasters).toBe(22_800);

      // Create second credit customer sales order (11,400 piasters)
      const custOrder2 = executeRegisteredAction(
        'pos.order.create',
        {
          branch_id: 'branch_br1',
          shift_id: shift.shift_id,
          order_type: 'takeaway',
          customer_id: customer.customer_id,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { order_id: string };
      executeRegisteredAction(
        'pos.order.addItems',
        { order_id: custOrder2.order_id, items: [{ item_id: retailItem.id, quantity: 1 }] },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      executeRegisteredAction(
        'pos.order.payAndComplete',
        { order_id: custOrder2.order_id, allow_credit_sale: true, payments: [] },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // 3. Allocate 1 single customer Payment Entry (receive = 25,000) across BOTH orders (22,800 full + 2,200 partial)
      const custPe = executeRegisteredAction(
        'accounting.paymentEntry.create',
        {
          branch_id: 'branch_br1',
          payment_type: 'receive',
          party_type: 'customer',
          party_id: customer.customer_id,
          payment_account_role: 'main_safe',
          paid_amount_piasters: 25_000,
          posting_date: today,
          references: [
            { reference_type: 'sales_order', reference_id: custOrder1.order_id, allocated_piasters: 22_800 },
            { reference_type: 'sales_order', reference_id: custOrder2.order_id, allocated_piasters: 2_200 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PaymentEntryRecordOutput;
      expect(custPe.docstatus).toBe(1);
      expect(custPe.allocated_amount_piasters).toBe(25_000);
      expect(custPe.unallocated_amount_piasters).toBe(0);

      // 4. Create 2 credit supplier purchase invoices (100,000 & 80,000 piasters = 180,000 total)
      const pur1 = executeRegisteredAction(
        'inventory.purchase.recordWithGl',
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_br1_main',
          supplier_id: supplier.id,
          invoice_number: 'AP-INV-001',
          invoice_date: today,
          lines: [
            {
              item_id: retailItem.id,
              purchase_qty: 20,
              quantity_base_units: 20,
              unit_cost_milli_piasters: 50_000,
              line_net_piasters: 100_000,
              line_vat_piasters: 0,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PurchaseRecordWithGlOutput;

      const pur2 = executeRegisteredAction(
        'inventory.purchase.recordWithGl',
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_br1_main',
          supplier_id: supplier.id,
          invoice_number: 'AP-INV-002',
          invoice_date: today,
          lines: [
            {
              item_id: retailItem.id,
              purchase_qty: 16,
              quantity_base_units: 16,
              unit_cost_milli_piasters: 50_000,
              line_net_piasters: 80_000,
              line_vat_piasters: 0,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PurchaseRecordWithGlOutput;

      // Reject over-allocation exceeding invoice outstanding
      expect(() =>
        executeRegisteredAction(
          'accounting.paymentEntry.create',
          {
            branch_id: 'branch_br1',
            payment_type: 'pay',
            party_type: 'supplier',
            party_id: supplier.id,
            payment_account_role: 'main_safe',
            paid_amount_piasters: 150_000,
            posting_date: today,
            references: [
              { reference_type: 'purchase_invoice', reference_id: pur1.purchase_invoice_id, allocated_piasters: 120_000 },
            ],
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/ALLOCATION_EXCEEDS_OUTSTANDING/);

      // Single supplier payment (150,000) allocated across BOTH invoices (100,000 full + 30,000 partial) + 20,000 unallocated advance
      const supPe = executeRegisteredAction(
        'accounting.paymentEntry.create',
        {
          branch_id: 'branch_br1',
          payment_type: 'pay',
          party_type: 'supplier',
          party_id: supplier.id,
          payment_account_role: 'main_safe',
          paid_amount_piasters: 150_000,
          posting_date: today,
          references: [
            { reference_type: 'purchase_invoice', reference_id: pur1.purchase_invoice_id, allocated_piasters: 100_000 },
            { reference_type: 'purchase_invoice', reference_id: pur2.purchase_invoice_id, allocated_piasters: 30_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PaymentEntryRecordOutput;
      expect(supPe.docstatus).toBe(1);
      expect(supPe.allocated_amount_piasters).toBe(130_000);
      expect(supPe.unallocated_amount_piasters).toBe(20_000);

      // Verify Party Statement & AR/AP Aging reconcile to 0 variance against GL 2010 & 1140
      const supStmt = executeRegisteredAction(
        'accounting.party.statement',
        { party_type: 'supplier', party_id: supplier.id, branch_id: 'branch_br1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PartyStatementOutput;
      expect(supStmt.closing_balance_piasters).toBe(30_000); // 180,000 - 150,000
      expect(supStmt.unallocated_advances.length).toBe(1);
      expect(supStmt.unallocated_advances[0]?.unallocated_amount_piasters).toBe(20_000);
      expect(supStmt.gl_reconciliation.ok).toBe(true);
      expect(supStmt.gl_reconciliation.variance_piasters).toBe(0);

      const custStmt = executeRegisteredAction(
        'accounting.party.statement',
        { party_type: 'customer', party_id: customer.customer_id, branch_id: 'branch_br1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PartyStatementOutput;
      expect(custStmt.closing_balance_piasters).toBe(9_200); // 34,200 - 25,000
      expect(custStmt.gl_reconciliation.ok).toBe(true);
      expect(custStmt.gl_reconciliation.variance_piasters).toBe(0);

      const agingAll = executeRegisteredAction(
        'reports.builtin.aging',
        { branch_id: 'branch_br1', as_of_date: today, party_type: 'all', only_outstanding: true },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as AgingReportOutput;
      expect(agingAll.gl_reconciliation.ok).toBe(true);
      expect(agingAll.gl_reconciliation.ap_variance_piasters).toBe(0);
      expect(agingAll.gl_reconciliation.ar_variance_piasters).toBe(0);
      expect(agingAll.gl_reconciliation.ap_gl_piasters).toBe(30_000);
      expect(agingAll.gl_reconciliation.ar_gl_piasters).toBe(9_200);

      // 5. Cancel supplier payment entry -> reverses GL & restores BOTH invoices to full unpaid balances!
      const cancelSupPe = executeRegisteredAction(
        'accounting.paymentEntry.cancel',
        { payment_entry_id: supPe.payment_entry_id, cancel_reason: 'شيك مرتجع' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PaymentEntryCancelOutput;
      expect(cancelSupPe.docstatus).toBe(2);
      expect(cancelSupPe.restored_reference_count).toBe(2);

      const inv1After = db
        .prepare('SELECT paid_amount_piasters, status FROM purchase_invoices WHERE id = ?')
        .get(pur1.purchase_invoice_id) as { paid_amount_piasters: number; status: string };
      const inv2After = db
        .prepare('SELECT paid_amount_piasters, status FROM purchase_invoices WHERE id = ?')
        .get(pur2.purchase_invoice_id) as { paid_amount_piasters: number; status: string };
      expect(Number(inv1After.paid_amount_piasters)).toBe(0);
      expect(inv1After.status).toBe('posted');
      expect(Number(inv2After.paid_amount_piasters)).toBe(0);
      expect(inv2After.status).toBe('posted');

      const agingAfterCancel = executeRegisteredAction(
        'reports.builtin.aging',
        { branch_id: 'branch_br1', as_of_date: today, party_type: 'all', only_outstanding: true },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as AgingReportOutput;
      expect(agingAfterCancel.gl_reconciliation.ok).toBe(true);
      expect(agingAfterCancel.gl_reconciliation.ap_gl_piasters).toBe(180_000);
      expect(agingAfterCancel.gl_reconciliation.ap_variance_piasters).toBe(0);
    } finally {
      db.close();
    }
  });

  it('[P13-T06] Official SQL stock_transfers + 1220 stock_in_transit + Per-Warehouse Moving Average (warehouse_item_costs) matching ERPNext formula & cashier cost masking', () => {
    const tmpDir = createTempDir('nexcore-p13-t06-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      seedFreshCompanyDatabase(db);
      const today = new Date().toISOString().slice(0, 10);

      const cashierId = createUser(db, {
        id: 'user_cashier_cost_mask',
        name: 'كاشير إخفاء التكلفة',
        roleId: 'role_cashier',
      });
      const accountantId = createUser(db, {
        id: 'user_acc_cost_view',
        name: 'محاسب عرض التكلفة',
        roleId: 'role_accountant',
      });

      const whB = executeRegisteredAction(
        'inventory.warehouse.create',
        { branch_id: 'branch_br1', name: 'المخزن B' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { warehouse_id: string };

      const shortageCc = executeRegisteredAction(
        'accounting.costCenter.create',
        {
          code: 'CC-TRANSIT-LOSS',
          name: 'مركز تكلفة فروق التحويل',
          branch_id: 'branch_br1',
          is_group: 0,
          is_default: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as CostCenterCreateOutput;

      // 1 kg = 100 base units (10g units) -> 400 EGP/kg = 400,000 milli-piasters/unit; 600 EGP/kg = 600,000 milli-piasters/unit
      const coffee = executeRegisteredAction(
        'inventory.item.create',
        {
          sku: 'WH-AVG-COFFEE',
          name: 'قهوة مختصة (متوسط لكل مخزن)',
          category_id: 'cat_default',
          item_type: 'raw_ingredient',
          base_unit: 'piece',
          purchase_unit_name: 'kg',
          conversion_to_base: 100,
          avg_cost_milli_piasters: 400_000,
          sale_price_piasters: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { id: string };

      const supplier = executeRegisteredAction(
        'inventory.supplier.create',
        { name: 'محمصة القهوة', phone: '01077778888' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { id: string };

      // Warehouse A buys 10 kg @ 400 EGP/kg = 400,000 piasters
      executeRegisteredAction(
        'inventory.purchase.recordWithGl',
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_br1_main',
          supplier_id: supplier.id,
          invoice_number: 'WH-A-001',
          invoice_date: today,
          lines: [
            {
              item_id: coffee.id,
              purchase_qty: 10,
              quantity_base_units: 1_000,
              unit_cost_milli_piasters: 400_000,
              line_net_piasters: 400_000,
              line_vat_piasters: 0,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Warehouse B buys 10 kg @ 600 EGP/kg = 600,000 piasters
      executeRegisteredAction(
        'inventory.purchase.recordWithGl',
        {
          branch_id: 'branch_br1',
          warehouse_id: whB.warehouse_id,
          supplier_id: supplier.id,
          invoice_number: 'WH-B-001',
          invoice_date: today,
          lines: [
            {
              item_id: coffee.id,
              purchase_qty: 10,
              quantity_base_units: 1_000,
              unit_cost_milli_piasters: 600_000,
              line_net_piasters: 600_000,
              line_vat_piasters: 0,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Verify independent moving averages per warehouse!
      const costA = getWarehouseItemCost(db, 'wh_br1_main', coffee.id);
      const costB = getWarehouseItemCost(db, whB.warehouse_id, coffee.id);
      expect(costA.avgCostMilliPiasters).toBe(400_000);
      expect(costB.avgCostMilliPiasters).toBe(600_000);

      // Dispatch 4 kg (400 units) from Warehouse A to Warehouse B -> DR 1220 (160,000) / CR 1210 (160,000)
      const dispatch = executeRegisteredAction(
        'inventory.transfer.dispatch',
        {
          from_warehouse_id: 'wh_br1_main',
          to_warehouse_id: whB.warehouse_id,
          items: [{ item_id: coffee.id, quantity_base_units: 400 }],
          shortage_cost_center_id: shortageCc.cost_center_id,
          notes: 'تحويل 4 كجم من مخزن A إلى مخزن B',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as TransferDispatchOutput;
      expect(dispatch.status).toBe('in_transit');
      expect(dispatch.dispatch_journal_entry_id).toBeTruthy();

      const dispatchJeLines = db
        .prepare(
          `SELECT a.code, jl.debit_piasters, jl.credit_piasters
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           WHERE jl.journal_entry_id = ?`,
        )
        .all(dispatch.dispatch_journal_entry_id ?? '') as Array<{
        code: string;
        debit_piasters: number;
        credit_piasters: number;
      }>;
      expect(dispatchJeLines.find((l) => l.code === '1220')?.debit_piasters).toBe(160_000);
      expect(dispatchJeLines.find((l) => l.code === '1210')?.credit_piasters).toBe(160_000);

      const transitMid = computeTransitParity(db, { branchId: 'branch_br1' });
      expect(transitMid.variance_piasters).toBe(0);
      expect(transitMid.gl_stock_in_transit_piasters).toBe(160_000);
      expect(computeStockVsGlParity(db, { branchId: 'branch_br1' }).variance_piasters).toBe(0);

      // Confirm Receive of 3 kg (300 units) => 1 kg (100 units) transit shortage = 40,000 piasters
      const receive = executeRegisteredAction(
        'inventory.transfer.confirmReceive',
        {
          transfer_id: dispatch.transfer_id,
          received_items: [{ item_id: coffee.id, received_quantity_base_units: 300 }],
          shortage_cost_center_id: shortageCc.cost_center_id,
          notes: 'استلام 3 كجم وعجز 1 كجم بالطريق',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as TransferConfirmReceiveOutput;
      expect(receive.status).toBe('received_with_variance');
      expect(receive.total_shortage_units).toBe(100);
      expect(receive.shortage_cost_piasters).toBe(40_000);

      // Warehouse B moving average = round((1000*600000 + 300*400000) / 1300) = 553846 milli-piasters
      const costBAfter = getWarehouseItemCost(db, whB.warehouse_id, coffee.id);
      expect(costBAfter.qtyBaseUnits).toBe(1_300);
      expect(costBAfter.avgCostMilliPiasters).toBe(553_846);

      // 1220 returns to exact 0, 5030 receives exact 40,000 on shortageCc, Stock-vs-GL = 0 & Transit = 0
      const transitAfter = computeTransitParity(db, { branchId: 'branch_br1' });
      expect(transitAfter.variance_piasters).toBe(0);
      expect(transitAfter.gl_stock_in_transit_piasters).toBe(0);
      expect(computeStockVsGlParity(db, { branchId: 'branch_br1' }).variance_piasters).toBe(0);

      const shortageGlRow = db
        .prepare(
          `SELECT jl.debit_piasters, jl.cost_center_id
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           WHERE jl.journal_entry_id = ? AND a.code = '5030'`,
        )
        .get(receive.shortage_journal_entry_id ?? '') as {
        debit_piasters: number;
        cost_center_id: string | null;
      };
      expect(Number(shortageGlRow.debit_piasters)).toBe(40_000);
      expect(shortageGlRow.cost_center_id).toBe(shortageCc.cost_center_id);

      // inventory.warehouseCost.list masks cost for cashier and exposes cost for owner/accountant
      const cashierCosts = executeRegisteredAction(
        'inventory.warehouseCost.list',
        { item_id: coffee.id },
        { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
      ).data as WarehouseCostListOutput;
      expect(cashierCosts.count).toBe(2);
      expect(cashierCosts.costs.every((c) => c.avg_cost_milli_piasters === null && c.total_valuation_piasters === null)).toBe(true);

      const accountantCosts = executeRegisteredAction(
        'inventory.warehouseCost.list',
        { item_id: coffee.id },
        { db, actorType: 'user', actorId: accountantId, deviceId: 'device_srv_br1' },
      ).data as WarehouseCostListOutput;
      expect(accountantCosts.costs.find((c) => c.warehouse_id === whB.warehouse_id)?.avg_cost_milli_piasters).toBe(553_846);

      // POS ready_item sale in Wh A uses Wh A's independent per-warehouse moving average (NOT blended global avg)
      const bottle = executeRegisteredAction(
        'inventory.item.create',
        {
          sku: 'P13-T06-WATER',
          name: 'مياه معدنية',
          category_id: 'cat_default',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'زجاجة',
          conversion_to_base: 1,
          sale_price_piasters: 3_000,
          vat_applicable: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { id: string };

      // Wh A (default prep warehouse for branch_br1) buys 10 pcs @ 1,000 piasters = 10,000 piasters
      executeRegisteredAction(
        'inventory.purchase.recordWithGl',
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_br1_main',
          supplier_id: supplier.id,
          invoice_number: 'P13-T06-WAT-A',
          invoice_date: today,
          lines: [{ item_id: bottle.id, purchase_qty: 10, line_net_piasters: 10_000, line_vat_piasters: 0 }],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Wh B buys 10 pcs @ 2,000 piasters = 20,000 piasters (global blended avg would be 1,500 piasters!)
      executeRegisteredAction(
        'inventory.purchase.recordWithGl',
        {
          branch_id: 'branch_br1',
          warehouse_id: whB.warehouse_id,
          supplier_id: supplier.id,
          invoice_number: 'P13-T06-WAT-B',
          invoice_date: today,
          lines: [{ item_id: bottle.id, purchase_qty: 10, line_net_piasters: 20_000, line_vat_piasters: 0 }],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      const posShift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_owner_default',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 10_000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { shift_id: string };
      const posOrd = executeRegisteredAction(
        'pos.order.create',
        { branch_id: 'branch_br1', device_id: 'device_srv_br1', shift_id: posShift.shift_id, order_type: 'takeaway' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { order_id: string };
      executeRegisteredAction(
        'pos.order.addItems',
        { order_id: posOrd.order_id, items: [{ item_id: bottle.id, quantity: 4 }] },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      executeRegisteredAction(
        'pos.order.payAndComplete',
        {
          order_id: posOrd.order_id,
          payments: [{ payment_method: 'cash', amount_piasters: 12_000, cash_tendered_piasters: 12_000 }],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Wh A MUST have booked exact 4 * 1,000 = 4,000 COGS (NOT 6,000), updated warehouse_item_costs to qty=6 & val=6,000!
      const whABottleCost = getWarehouseItemCost(db, 'wh_br1_main', bottle.id);
      expect(whABottleCost.qtyBaseUnits).toBe(6);
      expect(whABottleCost.avgCostMilliPiasters).toBe(1_000_000);
      expect(whABottleCost.totalValuationPiasters).toBe(6_000);
      const whBBottleCost = getWarehouseItemCost(db, whB.warehouse_id, bottle.id);
      expect(whBBottleCost.qtyBaseUnits).toBe(10);
      expect(whBBottleCost.avgCostMilliPiasters).toBe(2_000_000);
      expect(whBBottleCost.totalValuationPiasters).toBe(20_000);
      expect(computeStockVsGlParity(db, { branchId: 'branch_br1' }).variance_piasters).toBe(0);
    } finally {
      db.close();
    }
  });

  it('[P13-T07] Fiscal Years (auto calendar + custom non-overlapping + overlap guard), Period Closing Voucher (3030 dimension-wise), and Safe Owner-PIN Period Reopen', () => {
    const tmpDir = createTempDir('nexcore-p13-t07-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      seedFreshCompanyDatabase(db);
      const currentYear = Number.parseInt(new Date().toISOString().slice(0, 4), 10);
      const targetYear = currentYear + 1;
      const targetFyStart = `${String(targetYear)}-01-01`;
      const targetFyEnd = `${String(targetYear)}-12-31`;

      const accountantId = createUser(db, {
        id: 'user_acc_reopen',
        name: 'محاسب إعادة الفتح',
        roleId: 'role_accountant',
      });

      // 1. Auto-created current calendar fiscal year exists
      const fyList = executeRegisteredAction(
        'accounting.fiscalYear.list',
        {},
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as FiscalYearListOutput;
      expect(fyList.fiscal_years.some((f) => f.name === String(currentYear))).toBe(true);

      // 2. Reject overlapping fiscal year -> FISCAL_YEAR_OVERLAP
      expect(() =>
        executeRegisteredAction(
          'accounting.fiscalYear.create',
          {
            name: `FY-OVERLAP-${String(currentYear)}`,
            year_start_date: `${String(currentYear)}-06-01`,
            year_end_date: `${String(currentYear)}-12-31`,
            is_short_year: 1,
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/FISCAL_YEAR_OVERLAP/);

      // 3. Create custom non-overlapping next fiscal year
      const nextFy = executeRegisteredAction(
        'accounting.fiscalYear.create',
        {
          name: `FY-${String(targetYear)}`,
          year_start_date: targetFyStart,
          year_end_date: targetFyEnd,
          is_short_year: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as FiscalYearCreateOutput;
      expect(nextFy.status).toBe('open');

      // Create second cost center and post P&L across 2 cost centers in Jan + 1 entry in Feb
      const cc2 = executeRegisteredAction(
        'accounting.costCenter.create',
        { code: 'CC-PCV-2', name: 'مركز إقفال فرعي', branch_id: 'branch_br1', is_group: 0, is_default: 0 },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as CostCenterCreateOutput;

      executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: 'branch_br1',
          entry_date: `${String(targetYear)}-01-15`,
          description: 'إيراد يناير مركز افتراضي',
          cost_center_id: 'cc_branch_br1',
          lines: [
            { account_id: 'acc_1020', debit_piasters: 200_000, credit_piasters: 0 },
            { account_id: 'acc_4010', debit_piasters: 0, credit_piasters: 200_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: 'branch_br1',
          entry_date: `${String(targetYear)}-01-20`,
          description: 'مصروف يناير مركز فرعي',
          cost_center_id: cc2.cost_center_id,
          lines: [
            { account_id: 'acc_6020', debit_piasters: 50_000, credit_piasters: 0 },
            { account_id: 'acc_1020', debit_piasters: 0, credit_piasters: 50_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // 4. Period Closing Voucher closes Jan dimension-wise by (account_id, cost_center_id) into 3030 retained_earnings
      const pcvJan = executeRegisteredAction(
        'accounting.periodClosing.create',
        {
          branch_id: 'branch_br1',
          fiscal_year_id: nextFy.fiscal_year_id,
          period_start_date: `${String(targetYear)}-01-01`,
          period_end_date: `${String(targetYear)}-01-31`,
          remarks: 'إقفال يناير إلى الأرباح المحتجزة 3030',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PeriodClosingOutput;
      expect(pcvJan.docstatus).toBe(1);
      expect(pcvJan.net_income_piasters).toBe(150_000);
      expect(pcvJan.journal_entry_id).toBeTruthy();

      // Verify 3030 received dimension-wise lines (+200,000 on cc_branch_br1 and -50,000 on cc2 => net +150,000)
      const retainedLines = db
        .prepare(
          `SELECT jl.cost_center_id, jl.debit_piasters, jl.credit_piasters
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           WHERE jl.journal_entry_id = ? AND a.code = '3030'`,
        )
        .all(pcvJan.journal_entry_id ?? '') as Array<{
        cost_center_id: string | null;
        debit_piasters: number;
        credit_piasters: number;
      }>;
      expect(retainedLines.length).toBe(2);
      expect(retainedLines.find((l) => l.cost_center_id === 'cc_branch_br1')?.credit_piasters).toBe(200_000);
      expect(retainedLines.find((l) => l.cost_center_id === cc2.cost_center_id)?.debit_piasters).toBe(50_000);

      // Close February too so we can test sequential reopen block!
      const pcvFeb = executeRegisteredAction(
        'accounting.periodClosing.create',
        {
          branch_id: 'branch_br1',
          fiscal_year_id: nextFy.fiscal_year_id,
          period_start_date: `${String(targetYear)}-02-01`,
          period_end_date: `${String(targetYear)}-02-28`,
          remarks: 'إقفال فبراير',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PeriodClosingOutput;
      expect(pcvFeb.docstatus).toBe(1);

      // 5. Safe accounting.period.reopen guards:
      // 5a. Reject missing owner_pin
      expect(() =>
        executeRegisteredAction(
          'accounting.period.reopen',
          { branch_id: 'branch_br1', year: targetYear, month: 2, reason: 'Missing PIN' },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/owner_pin/i);

      // 5b. Reject invalid owner_pin
      expect(() =>
        executeRegisteredAction(
          'accounting.period.reopen',
          { branch_id: 'branch_br1', year: targetYear, month: 2, owner_pin: '9999', reason: 'Wrong PIN' },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/INVALID_PIN|PIN/i);

      // 5c. Reject non-owner without delegation
      expect(() =>
        executeRegisteredAction(
          'accounting.period.reopen',
          { branch_id: 'branch_br1', year: targetYear, month: 2, owner_pin: '0000', reason: 'Un-delegated' },
          { db, actorType: 'user', actorId: accountantId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/OWNER_OR_DELEGATION_REQUIRED/);

      // 5d. Reject reopening January while February is still closed!
      expect(() =>
        executeRegisteredAction(
          'accounting.period.reopen',
          { branch_id: 'branch_br1', year: targetYear, month: 1, owner_pin: '0000', reason: 'Out of order' },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/FUTURE_PERIOD_OR_PCV_CLOSED/);

      // 5e. Reopen Feb first, then reopen Jan -> posts clean 3030 reversal GL & writes audit_logs
      const reopenFeb = executeRegisteredAction(
        'accounting.period.reopen',
        { branch_id: 'branch_br1', year: targetYear, month: 2, owner_pin: '0000', reason: 'فتح فبراير أولاً' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PeriodReopenOutput;
      expect(reopenFeb.status).toBe('open');

      const reopenJan = executeRegisteredAction(
        'accounting.period.reopen',
        { branch_id: 'branch_br1', year: targetYear, month: 1, owner_pin: '0000', reason: 'إضافة قيد مراجعة يناير' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PeriodReopenOutput;
      expect(reopenJan.status).toBe('open');
      expect(reopenJan.reversal_journal_entry_ids.length).toBe(1);
      expect(reopenJan.cancelled_pcv_ids).toContain(pcvJan.period_closing_voucher_id);

      // Verify 3030 balance returned to exact 0 after closing reversal!
      const retainedNetRow = db
        .prepare(
          `SELECT COALESCE(SUM(jl.credit_piasters - jl.debit_piasters), 0) AS net
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           WHERE a.code = '3030'`,
        )
        .get() as { net: number };
      expect(Number(retainedNetRow.net)).toBe(0);

      // Verify reopened period accepts new postings again
      const postAfterReopen = executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: 'branch_br1',
          entry_date: `${String(targetYear)}-01-25`,
          description: 'قيد مراجعة بعد إعادة الفتح الآمن',
          lines: [
            { account_id: 'acc_6030', debit_piasters: 10_000, credit_piasters: 0 },
            { account_id: 'acc_1020', debit_piasters: 0, credit_piasters: 10_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherCreateOutput;
      expect(postAfterReopen.docstatus).toBe(1);

      // Verify audit_logs recorded accounting.period.reopen
      const auditRow = db
        .prepare(
          `SELECT action_name, actor_id, entity_id
           FROM audit_logs
           WHERE action_name = 'accounting.period.reopen' AND entity_id = ?
           ORDER BY timestamp DESC LIMIT 1`,
        )
        .get(reopenJan.period_id) as { action_name: string; actor_id: string; entity_id: string } | undefined;
      expect(auditRow?.action_name).toBe('accounting.period.reopen');
      expect(auditRow?.actor_id).toBe('user_owner_default');

      // 6. ERPNext sequential gap check: cannot close March while January has open period / unclosed P&L
      expect(() =>
        executeRegisteredAction(
          'accounting.periodClosing.create',
          {
            branch_id: 'branch_br1',
            fiscal_year_id: nextFy.fiscal_year_id,
            period_start_date: `${String(targetYear)}-03-01`,
            period_end_date: `${String(targetYear)}-03-31`,
            remarks: 'محاولة تخطي يناير المفتوح',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/PREVIOUS_PERIOD_NOT_CLOSED/);

      // 7. accounting.periodClosing.cancel requires BOTH domain perm + Owner PIN (cannot be bypassed by cashier with erp.document.cancel)
      const pcvJanReclose = executeRegisteredAction(
        'accounting.periodClosing.create',
        {
          branch_id: 'branch_br1',
          fiscal_year_id: nextFy.fiscal_year_id,
          period_start_date: `${String(targetYear)}-01-01`,
          period_end_date: `${String(targetYear)}-01-31`,
          remarks: 'إعادة إقفال يناير لاختبار حماية الإلغاء',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PeriodClosingOutput;
      expect(pcvJanReclose.docstatus).toBe(1);

      const cashierId = createUser(db, {
        id: 'u_p13_t07_cashier',
        name: 'كاشير اختبار',
        roleId: 'role_cashier',
        pin: '1212',
      });
      executeRegisteredAction(
        'core.permission.grant',
        { user_id: cashierId, permission_code: 'erp.document.cancel' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Cashier with ONLY erp.document.cancel MUST be denied on periodClosing.cancel AND journalVoucher.cancel
      expect(() =>
        executeRegisteredAction(
          'accounting.periodClosing.cancel',
          {
            period_closing_voucher_id: pcvJanReclose.period_closing_voucher_id,
            cancel_reason: 'محاولة كاشير غير مصرح',
            owner_pin: '0000',
          },
          { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/RBAC_DENIED/);

      expect(() =>
        executeRegisteredAction(
          'accounting.journalVoucher.cancel',
          {
            journal_voucher_id: postAfterReopen.journal_voucher_id,
            cancel_reason: 'محاولة كاشير إلغاء قيد محاسبي',
          },
          { db, actorType: 'user', actorId: cashierId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/RBAC_DENIED/);

      // Owner calling periodClosing.cancel with wrong PIN MUST fail
      expect(() =>
        executeRegisteredAction(
          'accounting.periodClosing.cancel',
          {
            period_closing_voucher_id: pcvJanReclose.period_closing_voucher_id,
            cancel_reason: 'إلغاء بـ PIN خاطئ',
            owner_pin: '9999',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/INVALID_PIN|PIN_LOCKED/);

      // Owner calling periodClosing.cancel with valid Owner PIN succeeds and reopens period cleanly
      const cancelledPcv = executeRegisteredAction(
        'accounting.periodClosing.cancel',
        {
          period_closing_voucher_id: pcvJanReclose.period_closing_voucher_id,
          cancel_reason: 'إلغاء رسمي برقم PIN المالك',
          owner_pin: '0000',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { docstatus: number; reopened_period_ids: string[] };
      expect(cancelledPcv.docstatus).toBe(2);
      expect(cancelledPcv.reopened_period_ids.length).toBeGreaterThanOrEqual(1);
    } finally {
      db.close();
    }
  });

  it('[P13-T08] Live HTTP Web Shell & CLI/MCP Parity + Plugin Entitlement (403 PLUGIN_DISABLED) + ADR-024 + NexPilot Freeze', { timeout: 60000 }, async () => {
    const tmpDir = createTempDir('nexcore-p13-t08-');
    const dbPath = path.join(tmpDir, 'live.sqlite');
    const db = openDatabase({ dbPath });
    applySchemaAndSeeds(db);
    seedFreshCompanyDatabase(db, { ownerPin: '0000' });
    let server: RunningWebShellServer | undefined;

    try {
      server = await startWebShellServer({
        db,
        dbPath,
        nexcoreHome: path.join(tmpDir, 'home'),
        host: '127.0.0.1',
        port: 0,
        requireLicense: false,
        allowLegacyTestBypass: true,
        enforceDeveloperPin: false,
      });

      const login = await loginCookie(server.url, '0000', 'user_owner_default');
      expect(login.status).toBe(200);
      const headers = {
        'Content-Type': 'application/json',
        Cookie: login.cookie,
      };

      // 1. /api/bootstrap exposes cost_centers, fiscal_years, and hierarchical accounts (parent_account_id, is_group, 1220)
      const bootRes = await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, { headers });
      expect(bootRes.status).toBe(200);
      const bootJson = (await bootRes.json()) as {
        ok: boolean;
        data: {
          cost_centers: Array<{ id: string; is_default: number }>;
          fiscal_years: Array<{ id: string; name: string }>;
          accounts: Array<{ id: string; code: string; parent_account_id: string | null; is_group: number }>;
        };
      };
      expect(bootJson.ok).toBe(true);
      expect(bootJson.data.cost_centers.some((c) => c.id === 'cc_branch_br1' && c.is_default === 1)).toBe(true);
      expect(bootJson.data.fiscal_years.length).toBeGreaterThanOrEqual(1);
      expect(bootJson.data.accounts.some((a) => a.code === '1220' && a.parent_account_id === 'acc_grp_1200')).toBe(true);
      expect(bootJson.data.accounts.some((a) => a.id === 'acc_grp_1000' && a.is_group === 1)).toBe(true);

      // 2. accounting.period.reopen works over live HTTP /api/action with owner_pin
      const testYear = Number.parseInt(new Date().toISOString().slice(0, 4), 10) - 1;
      const closeRes = await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'accounting.period.close',
          payload: {
            branch_id: 'branch_br1',
            year: testYear,
            month: 11,
            closed_by_user_id: 'user_owner_default',
          },
        }),
      });
      expect(closeRes.status).toBe(200);

      const reopenRes = await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'accounting.period.reopen',
          owner_pin: '0000',
          payload: {
            branch_id: 'branch_br1',
            year: testYear,
            month: 11,
            reason: 'اختبار إعادة الفتح عبر HTTP',
          },
        }),
      });
      const reopenJson = (await reopenRes.json()) as {
        ok: boolean;
        result?: { data?: PeriodReopenOutput };
      };
      expect(reopenRes.status).toBe(200);
      expect(reopenJson.ok).toBe(true);
      expect(reopenJson.result?.data?.status).toBe('open');

      // 2b. Cross-branch isolation & HTTP 403 error mapping on Phase 13 documents (omitting branch_id in payload)
      const branch2Setup = executeRegisteredAction(
        'inventory.branch.setup',
        { name: 'فرع المعادي', code: 'BR-MAADI' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as BranchSetupOutput;

      const br2ManagerId = createUser(db, {
        id: 'u_p13_t08_br2_mgr',
        name: 'مدير فرع المعادي',
        roleId: 'role_manager',
        pin: '4444',
        branchId: branch2Setup.branch_id,
      });
      const br1AccountantId = createUser(db, {
        id: 'u_p13_t08_br1_acc',
        name: 'محاسب فرع 1',
        roleId: 'role_accountant',
        pin: '5555',
        branchId: 'branch_br1',
      });

      // Create draft journal voucher in branch_br1
      const todayIso = new Date().toISOString().slice(0, 10);
      const br1DraftJv = executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: 'branch_br1',
          entry_date: todayIso,
          description: 'مسودة فرع 1 لعزل الفروع',
          save_as_draft: true,
          lines: [
            { account_id: 'acc_6030', debit_piasters: 5_000, credit_piasters: 0 },
            { account_id: 'acc_1020', debit_piasters: 0, credit_piasters: 5_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as JournalVoucherCreateOutput;

      // Branch-2 manager MUST receive HTTP 403 CROSS_BRANCH when submitting branch_br1 draft (branch_id omitted!)
      const mgrLogin = await loginCookie(server.url, '4444', br2ManagerId);
      expect(mgrLogin.status).toBe(200);
      const crossBranchRes = await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: mgrLogin.cookie },
        body: JSON.stringify({
          action: 'accounting.journalVoucher.submit',
          payload: { journal_voucher_id: br1DraftJv.journal_voucher_id },
        }),
      });
      expect(crossBranchRes.status).toBe(403);
      const crossBranchBody = (await crossBranchRes.json()) as { ok: boolean; error?: string };
      expect(crossBranchBody.error ?? '').toMatch(/CROSS_BRANCH/);

      // Un-delegated accountant calling Owner-only accounting.account.create MUST receive HTTP 403 (not 400)
      const accLogin = await loginCookie(server.url, '5555', br1AccountantId);
      expect(accLogin.status).toBe(200);
      const ownerOnlyRes = await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: accLogin.cookie },
        body: JSON.stringify({
          action: 'accounting.account.create',
          payload: {
            code: '6099',
            name: 'حساب غير مصرح',
            account_type: 'expense',
            parent_account_id: 'acc_grp_6000',
            is_group: 0,
          },
        }),
      });
      expect(ownerOnlyRes.status).toBe(403);
      const ownerOnlyBody = (await ownerOnlyRes.json()) as { ok: boolean; error?: string };
      expect(ownerOnlyBody.error ?? '').toMatch(/OWNER_OR_DELEGATION_REQUIRED/);

      // Accountant delegated ONLY erp.credit.sale MUST NOT bypass pos.order.pay
      executeRegisteredAction(
        'core.permission.grant',
        { user_id: br1AccountantId, permission_code: 'erp.credit.sale' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(() =>
        executeRegisteredAction(
          'pos.order.payAndComplete',
          {
            order_id: 'ord_nonexistent',
            payments: [{ payment_method: 'cash', amount_piasters: 1000 }],
          },
          { db, actorType: 'user', actorId: br1AccountantId, deviceId: 'device_srv_br1' },
        ),
      ).toThrow(/RBAC_DENIED/);

      // 2c. resolveBranchIdFromPayload & explicit_only entitlement guard block Phase 13 actions when NexBooks is disabled ONLY on target branch_br2
      const br2DraftJv = executeRegisteredAction(
        'accounting.journalVoucher.create',
        {
          branch_id: branch2Setup.branch_id,
          entry_date: todayIso,
          description: 'مسودة فرع 2 لاختبار resolveBranchIdFromPayload',
          save_as_draft: true,
          lines: [
            { account_id: 'acc_6030', debit_piasters: 3_000, credit_piasters: 0 },
            { account_id: 'acc_1020', debit_piasters: 0, credit_piasters: 3_000 },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: branch2Setup.device_id },
      ).data as JournalVoucherCreateOutput;
      expect(resolveBranchIdFromPayload(db, { journal_voucher_id: br2DraftJv.journal_voucher_id })).toBe(
        branch2Setup.branch_id,
      );

      const harnessBr2 = new NexCorePluginHarness();
      for (const depPlugin of [
        'nexcore.plugin.nexpulse',
        'nexcore.plugin.nexreports',
        'nexcore.plugin.nexkitchen',
        'nexcore.plugin.nexcash',
        'nexcore.plugin.nexcustody',
        'nexcore.plugin.nexbooks',
      ]) {
        if (harnessBr2.isPluginEnabled(db, branch2Setup.branch_id, depPlugin)) {
          harnessBr2.setPluginEnabled(
            db,
            branch2Setup.branch_id,
            depPlugin,
            false,
            {
              actorId: 'user_owner_default',
              deviceId: branch2Setup.device_id,
            },
            {},
            { cascadeDependents: true },
          );
        }
      }
      // Unscoped call (branchId: null, enforcePluginEntitlements: 'explicit_only') MUST still resolve branch_br2 and throw PLUGIN_DISABLED!
      expect(() =>
        executeRegisteredAction(
          'accounting.journalVoucher.submit',
          { journal_voucher_id: br2DraftJv.journal_voucher_id },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: branch2Setup.device_id,
            branchId: null,
            enforcePluginEntitlements: 'explicit_only',
          },
        ),
      ).toThrow(/PLUGIN_DISABLED/);

      // 3. Disabling nexcore.plugin.nexbooks (after its dependent plugins) returns 403 PLUGIN_DISABLED for Phase 13 accounting actions
      const harness = new NexCorePluginHarness();
      for (const depPlugin of [
        'nexcore.plugin.nexpulse',
        'nexcore.plugin.nexreports',
        'nexcore.plugin.nexkitchen',
        'nexcore.plugin.nexcash',
        'nexcore.plugin.nexcustody',
        'nexcore.plugin.nexbooks',
      ]) {
        if (harness.isPluginEnabled(db, 'branch_br1', depPlugin)) {
          harness.setPluginEnabled(
            db,
            'branch_br1',
            depPlugin,
            false,
            {
              actorId: 'user_owner_default',
              deviceId: 'device_srv_br1',
            },
            {},
            { cascadeDependents: true },
          );
        }
      }

      const disabledRes = await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'accounting.account.tree',
          payload: { branch_id: 'branch_br1' },
        }),
      });
      const disabledBody = (await disabledRes.json()) as { ok: boolean; error?: string };
      expect(disabledRes.status).toBe(403);
      expect(disabledBody.ok).toBe(false);
      expect(disabledBody.error ?? '').toMatch(/PLUGIN_DISABLED/);

      // 4. Registered Phase 13 actions present in defineAction registry
      const registeredNames = new Set(listRegisteredActions().map((a) => a.name));
      for (const expectedAction of [
        'core.permission.grant',
        'core.permission.revoke',
        'core.permission.listDelegated',
        'accounting.account.tree',
        'accounting.account.create',
        'accounting.costCenter.list',
        'accounting.costCenter.create',
        'accounting.journalVoucher.create',
        'accounting.paymentEntry.create',
        'accounting.party.statement',
        'accounting.fiscalYear.create',
        'accounting.periodClosing.create',
        'accounting.period.reopen',
        'inventory.purchase.submit',
        'inventory.purchase.cancel',
        'inventory.purchase.amend',
        'inventory.stockCount.submit',
        'inventory.stockCount.cancel',
        'inventory.stockCount.amend',
        'inventory.transfer.submit',
        'inventory.transfer.cancel',
        'inventory.transfer.amend',
        'inventory.warehouseCost.list',
      ]) {
        expect(registeredNames.has(expectedAction)).toBe(true);
      }

      // 5. ADR-024 exists & is non-empty, and packages/nexpilot has zero modifications since the Milestone-1 freeze (e47bd2d)
      const adrPath = path.join(
        WORKSPACE_ROOT,
        'docs',
        'architecture',
        'adr',
        'ADR-024-phase13-core-erpnext-foundations.md',
      );
      expect(fs.existsSync(adrPath)).toBe(true);
      const adrText = fs.readFileSync(adrPath, 'utf8');
      expect(adrText.length).toBeGreaterThan(500);
      expect(adrText).not.toMatch(/\bTBD\b/);

      const gitCandidates = [
        'git',
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
        'D:\\Tools\\cmder\\vendor\\git-for-windows\\cmd\\git.exe',
      ];
      let gitBin: string | null = null;
      for (const candidate of gitCandidates) {
        if (candidate !== 'git' && !fs.existsSync(candidate)) {
          continue;
        }
        try {
          execFileSync(candidate, ['--version'], { stdio: 'ignore' });
          gitBin = candidate;
          break;
        } catch {
          // try next candidate
        }
      }
      expect(gitBin).not.toBeNull();
      const nexpilotDiff = execFileSync(
        gitBin!,
        ['diff', '--name-only', 'e47bd2d', '--', 'packages/nexpilot'],
        { cwd: WORKSPACE_ROOT, encoding: 'utf8' },
      ).trim();
      expect(nexpilotDiff).toBe('');
    } finally {
      await server?.close();
      db.close();
    }
  });
});
