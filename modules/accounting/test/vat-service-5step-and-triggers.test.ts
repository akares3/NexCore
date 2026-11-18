import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  accountingJournalPostAction,
  buildSaleInvoiceJournalLines,
  calculateFiveStepTaxAndService,
  resolveBranchTaxPolicy,
} from '@nexcore/accounting';

const tempDirs: string[] = [];

function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p3-t02-'));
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

describe('P3-T02: 5-step VAT & service charge calculation, append-only triggers, and CHECK constraints', () => {
  it('P3-T02: computes exact 5-step vector (net 10000 -> service 1200 -> VAT 1568 -> total 12768)', () => {
    const db = createTestDb();
    try {
      const policy = resolveBranchTaxPolicy(db, 'branch_br1', 'tax_policy_br1_v1');
      expect(policy.tax_rate_bps).toBe(1400);
      expect(policy.service_charge_bps).toBe(1200);
      expect(policy.service_charge_scope).toBe('dine_in');
      expect(policy.service_base_config).toBe('net_after_discount');

      // Tax-inclusive menu item subtotal 11400 -> net 10000, 0 discount, dine_in
      const fromInclusive = calculateFiveStepTaxAndService({
        order_type: 'dine_in',
        policy,
        subtotal_piasters: 11400,
        discount_piasters: 0,
      });

      expect(fromInclusive.step1_net_before_discount_piasters).toBe(10000);
      expect(fromInclusive.step2_net_after_discount_piasters).toBe(10000);
      expect(fromInclusive.step3_service_charge_piasters).toBe(1200);
      expect(fromInclusive.step4_vat_base_piasters).toBe(11200);
      expect(fromInclusive.step4_vat_piasters).toBe(1568);
      expect(fromInclusive.step5_total_piasters).toBe(12768);

      // Net 12000 - Discount 2000 = 10000 net after discount -> same exact 1568 VAT / 12768 total
      const withDiscount = calculateFiveStepTaxAndService({
        order_type: 'dine_in',
        policy,
        subtotal_piasters: 12000,
        is_net_subtotal: true,
        discount_piasters: 2000,
      });

      expect(withDiscount.step1_net_before_discount_piasters).toBe(12000);
      expect(withDiscount.step2_discount_piasters).toBe(2000);
      expect(withDiscount.step2_net_after_discount_piasters).toBe(10000);
      expect(withDiscount.step3_service_charge_piasters).toBe(1200);
      expect(withDiscount.step4_vat_piasters).toBe(1568);
      expect(withDiscount.step5_total_piasters).toBe(12768);

      // Takeaway excludes dine-in service charge
      const takeaway = calculateFiveStepTaxAndService({
        order_type: 'takeaway',
        policy,
        subtotal_piasters: 11400,
      });
      expect(takeaway.step3_service_charge_piasters).toBe(0);
      expect(takeaway.step4_vat_piasters).toBe(1400);
      expect(takeaway.step5_total_piasters).toBe(11400);

      // Post balanced journal entry + outbox accounting.sale_posted
      const { lines } = buildSaleInvoiceJournalLines({
        breakdown: withDiscount,
        paymentAccountRole: 'bank_card_pos',
        applyCashRounding: false,
        cashRoundingStepPiasters: policy.cash_rounding_step_piasters,
      });

      const posted = accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-01-10',
          description: 'Dine-in VAT vector check',
          reference_type: 'order',
          reference_id: 'ord_vector_1',
          lines,
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'je-vector-1',
        },
      );

      expect(posted.data.total_debit_piasters).toBe(14768);
      expect(posted.data.total_credit_piasters).toBe(14768);
      expect(posted.outboxEventId).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it('P3-T02: UPDATE/DELETE on branch_tax_policies, journal_entries, and journal_lines ABORT via triggers and CHECK prevents invalid lines', () => {
    const db = createTestDb();
    try {
      const jeRes = accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-01-12',
          description: 'Immutability test entry',
          lines: [
            { system_role: 'cash_drawer', debit_piasters: 5000, credit_piasters: 0 },
            { system_role: 'sales_revenue_takeaway', debit_piasters: 0, credit_piasters: 5000 },
          ],
        },
        { db, actorType: 'system', idempotencyKey: 'je-immut-1' },
      );

      const lineRow = db
        .prepare('SELECT id FROM journal_lines WHERE journal_entry_id = ? LIMIT 1')
        .get(jeRes.data.journal_entry_id) as { id: string };

      // 1. branch_tax_policies append-only triggers
      expect(() =>
        db.prepare("UPDATE branch_tax_policies SET tax_rate_bps = 1500 WHERE id = 'tax_policy_br1_v1'").run(),
      ).toThrow(/append-only/);
      expect(() =>
        db.prepare("DELETE FROM branch_tax_policies WHERE id = 'tax_policy_br1_v1'").run(),
      ).toThrow(/append-only/);

      // 2. journal_entries append-only triggers
      expect(() =>
        db
          .prepare("UPDATE journal_entries SET description = 'tampered' WHERE id = ?")
          .run(jeRes.data.journal_entry_id),
      ).toThrow(/append-only/);
      expect(() =>
        db.prepare('DELETE FROM journal_entries WHERE id = ?').run(jeRes.data.journal_entry_id),
      ).toThrow(/append-only/);

      // 3. journal_lines append-only triggers
      expect(() =>
        db.prepare('UPDATE journal_lines SET debit_piasters = 9999 WHERE id = ?').run(lineRow.id),
      ).toThrow(/append-only/);
      expect(() =>
        db.prepare('DELETE FROM journal_lines WHERE id = ?').run(lineRow.id),
      ).toThrow(/append-only/);

      // 4. journal_lines CHECK constraints forbid both > 0 or both 0
      expect(() =>
        db
          .prepare(
            `INSERT INTO journal_lines (id, journal_entry_id, account_id, debit_piasters, credit_piasters)
             VALUES ('bad_both_pos', ?, 'acc_1010', 100, 100)`,
          )
          .run(jeRes.data.journal_entry_id),
      ).toThrow(/CHECK constraint/);

      expect(() =>
        db
          .prepare(
            `INSERT INTO journal_lines (id, journal_entry_id, account_id, debit_piasters, credit_piasters)
             VALUES ('bad_both_zero', ?, 'acc_1010', 0, 0)`,
          )
          .run(jeRes.data.journal_entry_id),
      ).toThrow(/CHECK constraint/);
    } finally {
      db.close();
    }
  });
});
