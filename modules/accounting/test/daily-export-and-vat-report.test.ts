import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  accountingExpenseCategoryCreateAction,
  accountingExpenseRecordAction,
  accountingJournalPostAction,
  accountingReconcileOutboxAction,
  accountingReportsDailyExportAction,
  accountingReportsDailyProfitLossAction,
  accountingReportsVatAction,
  readExportedXlsxRows,
} from '@nexcore/accounting';

const tempDirs: string[] = [];

function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p3-t05-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
  applySchemaAndSeeds(db);
  return { dir, db };
}

function parseCsvLines(csvText: string): string[][] {
  const lines = csvText.trimEnd().split(/\r?\n/);
  return lines.map((line) => {
    const cols: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i] ?? '';
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        cols.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    cols.push(current);
    return cols;
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('P3-T05: Offline CSV/XLSX daily export, VAT monthly report, P&L, and outbox reconciliation', () => {
  it('P3-T05: exports identical offline CSV and XLSX matching journal lines and computes exact monthly VAT report', () => {
    const { dir, db } = createTestDb();
    try {
      db.prepare(
        `INSERT INTO shifts (
          id, branch_id, device_id, cashier_user_id, tax_policy_id, status, opened_at, opening_float_piasters
        ) VALUES (
          'shift_mar_1', 'branch_br1', 'device_srv_br1', 'user_owner_default', 'tax_policy_br1_v1', 'open', '2026-03-05T08:00:00Z', 10000
        )`,
      ).run();

      // 1. Dine-in sale: net 10000, service 1200, VAT output 1568, cash 12770 (rounding gain 2)
      accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-03-05',
          description: 'Dine-in sale #1',
          reference_type: 'order',
          reference_id: 'ord_mar_1',
          lines: [
            { system_role: 'cash_drawer', debit_piasters: 12770, credit_piasters: 0 },
            { system_role: 'sales_revenue_dine_in', debit_piasters: 0, credit_piasters: 10000 },
            { system_role: 'service_charge_revenue', debit_piasters: 0, credit_piasters: 1200 },
            { system_role: 'vat_output_payable', debit_piasters: 0, credit_piasters: 1568 },
            { system_role: 'rounding_gain_loss', debit_piasters: 0, credit_piasters: 2 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'mar-sale-1',
        },
      );

      // 2. Supplier purchase with input VAT 700
      accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-03-06',
          description: 'Dairy supplier invoice',
          reference_type: 'supplier_invoice',
          reference_id: 'sinv_mar_1',
          lines: [
            { system_role: 'inventory_asset', debit_piasters: 5000, credit_piasters: 0 },
            { system_role: 'vat_input_receivable', debit_piasters: 700, credit_piasters: 0 },
            { system_role: 'supplier_payable', debit_piasters: 0, credit_piasters: 5700 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'mar-pur-1',
        },
      );

      // 3. Partial VAT output refund debiting 280 from vat_output_payable
      accountingJournalPostAction.execute(
        {
          branch_id: 'branch_br1',
          entry_date: '2026-03-07',
          description: 'Partial item refund',
          reference_type: 'order_refund',
          reference_id: 'ord_mar_1',
          lines: [
            { system_role: 'sales_revenue_dine_in', debit_piasters: 2000, credit_piasters: 0 },
            { system_role: 'vat_output_payable', debit_piasters: 280, credit_piasters: 0 },
            { system_role: 'cash_drawer', debit_piasters: 0, credit_piasters: 2280 },
          ],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'mar-ref-1',
        },
      );

      // 4. Branch operating expense 1500
      const expCat = accountingExpenseCategoryCreateAction.execute(
        { name: 'Cleaning', account_id: 'acc_6010' },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'mar-expcat',
        },
      );
      accountingExpenseRecordAction.execute(
        {
          branch_id: 'branch_br1',
          shift_id: 'shift_mar_1',
          category_id: expCat.data.id,
          amount_piasters: 1500,
          paid_from_account_role: 'cash_drawer',
          entry_date: '2026-03-07',
          notes: 'Detergents',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: 'mar-exp-1',
        },
      );

      // Verify VAT report exact piaster match against raw journal lines
      const vatReport = accountingReportsVatAction.execute(
        { branch_id: 'branch_br1', year: 2026, month: 3 },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(vatReport.data.vat_output_credit_piasters).toBe(1568);
      expect(vatReport.data.vat_output_debit_piasters).toBe(280);
      expect(vatReport.data.net_vat_output_piasters).toBe(1288);
      expect(vatReport.data.vat_input_debit_piasters).toBe(700);
      expect(vatReport.data.net_vat_payable_piasters).toBe(588);
      expect(vatReport.data.journal_entry_count).toBe(4);

      const rawVatOutput = db
        .prepare(
          `SELECT COALESCE(SUM(jl.credit_piasters - jl.debit_piasters), 0) AS net_val
           FROM journal_lines jl
           WHERE jl.account_id = 'acc_2020'`,
        )
        .get() as { net_val: number };
      expect(vatReport.data.net_vat_output_piasters).toBe(rawVatOutput.net_val);

      // Verify Daily Profit & Loss + Outbox Reconcile
      const pnl = accountingReportsDailyProfitLossAction.execute(
        { branch_id: 'branch_br1', from_date: '2026-03-01', to_date: '2026-03-31' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(pnl.data.total_revenue_piasters).toBe(9200); // 10000 + 1200 - 2000
      expect(pnl.data.total_expense_piasters).toBe(1498); // 1500 cleaning - 2 rounding gain

      const reconcile = accountingReconcileOutboxAction.execute(
        { branch_id: 'branch_br1', shift_id: 'shift_mar_1' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(reconcile.data.is_reconciled).toBe(true);

      // Export CSV
      const csvPath = path.join(dir, 'ledger-march.csv');
      const csvExport = accountingReportsDailyExportAction.execute(
        {
          branch_id: 'branch_br1',
          from_date: '2026-03-01',
          to_date: '2026-03-31',
          format: 'csv',
          output_path: csvPath,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Export XLSX
      const xlsxPath = path.join(dir, 'ledger-march.xlsx');
      const xlsxExport = accountingReportsDailyExportAction.execute(
        {
          branch_id: 'branch_br1',
          from_date: '2026-03-01',
          to_date: '2026-03-31',
          format: 'xlsx',
          output_path: xlsxPath,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      expect(csvExport.data.row_count).toBe(13); // 5 + 3 + 3 + 2 journal lines
      expect(xlsxExport.data.row_count).toBe(13);
      expect(csvExport.data.total_debit_piasters).toBe(22250);
      expect(csvExport.data.total_credit_piasters).toBe(22250);
      expect(xlsxExport.data.total_debit_piasters).toBe(22250);

      const csvRows = parseCsvLines(fs.readFileSync(csvPath, 'utf8'));
      const xlsxParsed = readExportedXlsxRows(xlsxPath);

      expect(xlsxParsed.entries).toContain('xl/worksheets/sheet1.xml');
      expect(csvRows).toHaveLength(14); // header + 13 lines
      expect(xlsxParsed.rows).toEqual(csvRows);
    } finally {
      db.close();
    }
  });
});
