import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  REQUIRED_ACCOUNT_SYSTEM_ROLES,
  applySchemaAndSeeds,
  openDatabase,
  verifyBootGuard,
} from '@nexcore/database';
import {
  accountingOpeningBalanceSetAction,
  accountingReportsBalancesAction,
  verifyAccountingChartIntegrity,
} from '@nexcore/accounting';

const tempDirs: string[] = [];

function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p3-t01-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);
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

describe('P3-T01: 35-account chart seed, boot guard, and opening equity balance', () => {
  it('P3-T01: seeds 35 active unique system roles and passes integrity guard', () => {
    const db = createTestDb();
    try {
      const countRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM accounts')
        .get() as { cnt: number };
      expect(countRow.cnt).toBe(35);

      const roleRows = db
        .prepare(
          `SELECT id, code, system_role, is_active
           FROM accounts
           WHERE system_role IS NOT NULL`,
        )
        .all() as Array<{ id: string; code: string; system_role: string; is_active: number }>;

      expect(roleRows).toHaveLength(35);
      expect(roleRows.every((r) => r.is_active === 1)).toBe(true);

      const uniqueRoles = new Set(roleRows.map((r) => r.system_role));
      expect(uniqueRoles.size).toBe(35);
      for (const requiredRole of REQUIRED_ACCOUNT_SYSTEM_ROLES) {
        expect(uniqueRoles.has(requiredRole)).toBe(true);
      }

      const integrity = verifyAccountingChartIntegrity(db);
      expect(integrity.totalAccounts).toBe(35);
      expect(integrity.activeRequiredRoles).toBe(35);
    } finally {
      db.close();
    }
  });

  it('P3-T01: boot guard rejects operation when any required system_role is deactivated or missing', () => {
    const db = createTestDb();
    try {
      db.prepare("UPDATE accounts SET is_active = 0 WHERE system_role = 'vat_output_payable'").run();

      expect(() => verifyBootGuard(db)).toThrow(/vat_output_payable/);
      expect(() => verifyAccountingChartIntegrity(db)).toThrow(/vat_output_payable/);
      expect(() =>
        accountingOpeningBalanceSetAction.execute(
          {
            branch_id: 'branch_br1',
            account_id: 'acc_1020',
            amount_piasters: 50000,
            as_of_date: '2026-01-01',
          },
          { db, actorType: 'system' },
        ),
      ).toThrow(/vat_output_payable/);

      db.prepare("UPDATE accounts SET is_active = 1 WHERE system_role = 'vat_output_payable'").run();
      db.prepare("DELETE FROM accounts WHERE system_role = 'rounding_gain_loss'").run();

      expect(() => verifyBootGuard(db)).toThrow(/rounding_gain_loss/);
      expect(() => verifyAccountingChartIntegrity(db)).toThrow(/rounding_gain_loss/);
    } finally {
      db.close();
    }
  });

  it('P3-T01: accounting.openingBalance.set creates balanced entries via owner_capital + liabilities and balances report matches', () => {
    const db = createTestDb();
    try {
      // Dry-run rolls back cleanly without persisting opening balance or journal entries
      const dryRes = accountingOpeningBalanceSetAction.execute(
        {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 250000,
          as_of_date: '2026-01-01',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          dryRun: true,
        },
      );
      expect(dryRes.dryRun).toBe(true);
      expect(
        (db.prepare('SELECT COUNT(*) AS cnt FROM opening_balances').get() as { cnt: number }).cnt,
      ).toBe(0);

      // Opening Asset 1: Main Safe 200,000 piasters
      const obSafe = accountingOpeningBalanceSetAction.execute(
        {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 200000,
          as_of_date: '2026-01-01',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ob-safe-1',
        },
      );

      // Idempotent replay returns same result without duplicating ledger rows
      const obSafeReplay = accountingOpeningBalanceSetAction.execute(
        {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 200000,
          as_of_date: '2026-01-01',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ob-safe-1',
        },
      );
      expect(obSafeReplay.deduplicated).toBe(true);
      expect(obSafeReplay.data.journal_entry_id).toBe(obSafe.data.journal_entry_id);

      // Opening Asset 2: Inventory Asset 150,000 piasters
      accountingOpeningBalanceSetAction.execute(
        {
          branch_id: 'branch_br1',
          account_id: 'acc_1210',
          amount_piasters: 150000,
          as_of_date: '2026-01-01',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ob-inv-1',
        },
      );

      // Opening Liability: Supplier Payable 90,000 piasters against owner_capital
      accountingOpeningBalanceSetAction.execute(
        {
          branch_id: 'branch_br1',
          account_id: 'acc_2010',
          amount_piasters: 90000,
          as_of_date: '2026-01-01',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'ob-sup-1',
        },
      );

      const balancesRes = accountingReportsBalancesAction.execute(
        { branch_id: 'branch_br1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      expect(balancesRes.data.is_balanced).toBe(true);
      expect(balancesRes.data.total_debits_piasters).toBe(440000);
      expect(balancesRes.data.total_credits_piasters).toBe(440000);
      expect(balancesRes.data.trial_balance_debit_piasters).toBe(350000);
      expect(balancesRes.data.trial_balance_credit_piasters).toBe(350000);

      const safeAcc = balancesRes.data.accounts.find((a) => a.system_role === 'main_safe');
      const invAcc = balancesRes.data.accounts.find((a) => a.system_role === 'inventory_asset');
      const supAcc = balancesRes.data.accounts.find((a) => a.system_role === 'supplier_payable');
      const equityAcc = balancesRes.data.accounts.find((a) => a.system_role === 'owner_capital');

      expect(safeAcc?.net_balance_piasters).toBe(200000);
      expect(invAcc?.net_balance_piasters).toBe(150000);
      expect(supAcc?.net_balance_piasters).toBe(90000);
      // Net equity = Assets (350,000) - Liabilities (90,000) = 260,000 piasters
      expect(equityAcc?.net_balance_piasters).toBe(260000);
    } finally {
      db.close();
    }
  });
});
