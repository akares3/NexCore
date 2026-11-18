import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  accountingJournalPostAction,
  accountingPeriodCloseAction,
  accountingReportsBalancesAction,
} from '@nexcore/accounting';

const tempDirs: string[] = [];

function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p3-t04-'));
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

describe('P3-T04: Accounting period close lock trigger and cross-period refund reversal', () => {
  it('P3-T04: closes monthly period, aborts inserts to closed period via trigger, and allows reversal in subsequent open period', () => {
    const db = createTestDb();
    try {
      // Post original sale in Jan 2026
      const origSale = accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-01-20',
          description: 'January dine-in sale',
          reference_type: 'order',
          reference_id: 'ord_jan_101',
          lines: [
            { system_role: 'cash_drawer', debit_piasters: 11400, credit_piasters: 0 },
            { system_role: 'sales_revenue_dine_in', debit_piasters: 0, credit_piasters: 10000 },
            { system_role: 'vat_output_payable', debit_piasters: 0, credit_piasters: 1400 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'je-jan-sale',
        },
      );

      // Close Jan 2026 period
      const closedPeriod = accountingPeriodCloseAction.execute(
        {
          branch_id: 'branch_br1',
          year: 2026,
          month: 1,
          closed_by_user_id: 'user_owner_default',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'close-2026-01',
        },
      );

      expect(closedPeriod.data.status).toBe('closed');
      expect(closedPeriod.data.closed_by).toBe('user_owner_default');
      expect(closedPeriod.data.closed_at).toBeTruthy();

      // Raw SQL insert into closed period MUST abort via trg_journal_entries_closed_period
      expect(() =>
        db
          .prepare(
            `INSERT INTO journal_entries (
              id, branch_id, period_id, entry_number, entry_date, description,
              reference_type, reference_id, idempotency_key, created_by, created_at
            ) VALUES (
              'je_illegal', 'branch_br1', ?, 'JE-ILLEGAL-1', '2026-01-25', 'Backdated post',
              'manual', 'ref_illegal_1', 'idemp-illegal', 'user_owner_default', '2026-01-25T10:00:00Z'
            )`,
          )
          .run(origSale.data.period_id),
      ).toThrow(/closed accounting period/);

      // Action-level post targeting closed period also aborts cleanly via trigger
      expect(() =>
        accountingJournalPostAction.execute(
          {
            branch_id: 'branch_br1',
            entry_date: '2026-01-28',
            description: 'Backdated January entry',
            lines: [
              { system_role: 'cash_drawer', debit_piasters: 1000, credit_piasters: 0 },
              { system_role: 'sales_revenue_takeaway', debit_piasters: 0, credit_piasters: 1000 },
            ],
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'je-jan-late',
          },
        ),
      ).toThrow(/closed accounting period/);

      // Cross-period refund/reversal posted in OPEN February 2026 referencing closed January entry succeeds
      const reversal = accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-02-03',
          description: 'Cross-period customer refund for ord_jan_101',
          reversal_of_entry_id: origSale.data.journal_entry_id,
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'je-feb-refund',
        },
      );

      expect(reversal.data.reversal_of_entry_id).toBe(origSale.data.journal_entry_id);
      expect(reversal.data.period_id).not.toBe(origSale.data.period_id);
      expect(reversal.data.total_debit_piasters).toBe(11400);
      expect(reversal.data.total_credit_piasters).toBe(11400);

      // Cumulative balances across Jan + Feb cancel to 0 and stay balanced
      const balances = accountingReportsBalancesAction.execute(
        { branch_id: 'branch_br1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(balances.data.is_balanced).toBe(true);
      const vatOut = balances.data.accounts.find((a) => a.system_role === 'vat_output_payable');
      const revDine = balances.data.accounts.find((a) => a.system_role === 'sales_revenue_dine_in');
      expect(vatOut?.net_balance_piasters).toBe(0);
      expect(revDine?.net_balance_piasters).toBe(0);
    } finally {
      db.close();
    }
  });
});
