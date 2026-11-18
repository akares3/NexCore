import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  accountingExpenseCategoryCreateAction,
  accountingExpenseRecordAction,
  accountingJournalPostAction,
  accountingSafeTransferAction,
  applyInvoiceCashRounding,
  buildSaleInvoiceJournalLines,
  calculateFiveStepTaxAndService,
  resolveBranchTaxPolicy,
} from '@nexcore/accounting';

const tempDirs: string[] = [];

function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p3-t03-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);
  return db;
}

function seedShiftAndUsers(db: ReturnType<typeof openDatabase>) {
  db.prepare(
    `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
     VALUES
       ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', 'seeded_test_pin_hash', 'role_manager', 1, '2026-01-01T00:00:00Z'),
       ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', 'seeded_test_pin_hash', 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
  ).run();

  db.prepare(
    `INSERT INTO shifts (
      id, branch_id, device_id, cashier_user_id, tax_policy_id, status, opened_at, opening_float_piasters
    ) VALUES (
      'shift_p3_1', 'branch_br1', 'device_srv_br1', 'user_cashier_1', 'tax_policy_br1_v1', 'open', '2026-01-15T08:00:00Z', 10000
    )`,
  ).run();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('P3-T03: Invoice-level integer cash rounding and drawer expense cap approval', () => {
  it('P3-T03: applies integer cash rounding once on invoice total and posts variance to rounding_gain_loss (acc_6040)', () => {
    const db = createTestDb();
    try {
      const policy = resolveBranchTaxPolicy(db, 'branch_br1', 'tax_policy_br1_v1');
      expect(policy.cash_rounding_step_piasters).toBe(5);

      // 12768 -> rounds half-up to 12770 (+2 gain)
      const roundUp = applyInvoiceCashRounding(12768, policy.cash_rounding_step_piasters);
      expect(roundUp.roundedTotalPiasters).toBe(12770);
      expect(roundUp.roundingDeltaPiasters).toBe(2);

      // 12767 -> rounds down to 12765 (-2 loss)
      const roundDown = applyInvoiceCashRounding(12767, policy.cash_rounding_step_piasters);
      expect(roundDown.roundedTotalPiasters).toBe(12765);
      expect(roundDown.roundingDeltaPiasters).toBe(-2);

      // Verify invoice-level rounding differs from summing per-line rounding:
      // two items totaling 12768 where each unrounded total is 6384 -> per line 6385*2 = 12770 vs exact 6382*2=12764
      const itemA = applyInvoiceCashRounding(6382, 5); // 6380 (-2)
      const itemB = applyInvoiceCashRounding(6382, 5); // 6380 (-2) -> sum 12760
      const onceOnInvoice = applyInvoiceCashRounding(6382 + 6382, 5); // 12764 -> 12765 (+1)
      expect(onceOnInvoice.roundedTotalPiasters).not.toBe(
        itemA.roundedTotalPiasters + itemB.roundedTotalPiasters,
      );

      // Post dine-in cash order (total 12768 -> rounded cash 12770, rounding gain 2)
      const breakdown = calculateFiveStepTaxAndService({
        order_type: 'dine_in',
        policy,
        subtotal_piasters: 11400,
      });
      const { lines, rounding } = buildSaleInvoiceJournalLines({
        breakdown,
        paymentAccountRole: 'cash_drawer',
        applyCashRounding: true,
        cashRoundingStepPiasters: policy.cash_rounding_step_piasters,
      });

      expect(rounding.roundedTotalPiasters).toBe(12770);
      expect(rounding.roundingDeltaPiasters).toBe(2);

      const je = accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-01-15',
          description: 'Cash sale with invoice rounding',
          lines,
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'je-round-1',
        },
      );

      expect(je.data.total_debit_piasters).toBe(12770);
      expect(je.data.total_credit_piasters).toBe(12770);

      const roundLine = db
        .prepare(
          `SELECT jl.debit_piasters, jl.credit_piasters
           FROM journal_lines jl
           WHERE jl.journal_entry_id = ? AND jl.account_id = 'acc_6040'`,
        )
        .get(je.data.journal_entry_id) as { debit_piasters: number; credit_piasters: number };
      expect(roundLine).toEqual({ debit_piasters: 0, credit_piasters: 2 });
    } finally {
      db.close();
    }
  });

  it('P3-T03: rejects drawer expense above 50000 piasters without manager/owner approval and posts to expense_categories account when approved', () => {
    const db = createTestDb();
    try {
      seedShiftAndUsers(db);

      const category = accountingExpenseCategoryCreateAction.execute(
        {
          id: 'expcat_ops',
          name: 'Daily Branch Supplies',
          account_id: 'acc_6010',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'cat-1',
        },
      );

      // 1. At exact cap (50000) succeeds without approval override
      const withinCap = accountingExpenseRecordAction.execute(
        {
          branch_id: 'branch_br1',
          shift_id: 'shift_p3_1',
          category_id: category.data.id,
          amount_piasters: 50000,
          paid_from_account_role: 'cash_drawer',
          entry_date: '2026-01-15',
          notes: 'Ice and cups',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'exp-cap-ok',
        },
      );
      expect(withinCap.data.amount_piasters).toBe(50000);
      expect(withinCap.data.accounting_status).toBe('posted');

      // 2. Above cap (50001) without approved_by_user_id is REJECTED
      expect(() =>
        accountingExpenseRecordAction.execute(
          {
            branch_id: 'branch_br1',
            shift_id: 'shift_p3_1',
            category_id: category.data.id,
            amount_piasters: 50001,
            paid_from_account_role: 'cash_drawer',
            entry_date: '2026-01-15',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'exp-cap-fail-1',
          },
        ),
      ).toThrow(/DRAWER_EXPENSE_CAP_EXCEEDED/);

      // 3. Above cap approved by non-manager cashier is REJECTED
      expect(() =>
        accountingExpenseRecordAction.execute(
          {
            branch_id: 'branch_br1',
            shift_id: 'shift_p3_1',
            category_id: category.data.id,
            amount_piasters: 50001,
            paid_from_account_role: 'cash_drawer',
            approved_by_user_id: 'user_cashier_1',
            entry_date: '2026-01-15',
          },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
            idempotencyKey: 'exp-cap-fail-2',
          },
        ),
      ).toThrow(/DRAWER_EXPENSE_APPROVAL_DENIED/);

      // 4. Above cap approved by manager succeeds and posts DR acc_6010 / CR acc_1010
      const approved = accountingExpenseRecordAction.execute(
        {
          branch_id: 'branch_br1',
          shift_id: 'shift_p3_1',
          category_id: category.data.id,
          amount_piasters: 75000,
          paid_from_account_role: 'cash_drawer',
          approved_by_user_id: 'user_manager_1',
          entry_date: '2026-01-15',
          notes: 'Emergency maintenance approved by manager',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_manager_1',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'exp-cap-approved',
        },
      );

      expect(approved.data.approved_by_user_id).toBe('user_manager_1');
      expect(approved.data.expense_account_id).toBe('acc_6010');

      const lines = db
        .prepare(
          `SELECT account_id, debit_piasters, credit_piasters
           FROM journal_lines
           WHERE journal_entry_id = ?
           ORDER BY debit_piasters DESC`,
        )
        .all(approved.data.journal_entry_id) as Array<{
        account_id: string;
        debit_piasters: number;
        credit_piasters: number;
      }>;

      expect(lines).toEqual([
        { account_id: 'acc_6010', debit_piasters: 75000, credit_piasters: 0 },
        { account_id: 'acc_1010', debit_piasters: 0, credit_piasters: 75000 },
      ]);

      // Safe transfer also moves funds cleanly between drawer and main_safe
      const transfer = accountingSafeTransferAction.execute(
        {
          branch_id: 'branch_br1',
          from_account_role: 'cash_drawer',
          to_account_role: 'main_safe',
          amount_piasters: 100000,
          entry_date: '2026-01-15',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'safe-tx-1',
        },
      );
      expect(transfer.data.from_account_id).toBe('acc_1010');
      expect(transfer.data.to_account_id).toBe('acc_1020');
    } finally {
      db.close();
    }
  });
});
