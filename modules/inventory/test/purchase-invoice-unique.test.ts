import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  inventoryItemCreateAction,
  inventoryPurchaseSettleAction,
  inventoryRecordPurchaseAction,
  inventorySupplierCreateAction,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p2-t02-'));
  tempDirs.push(dir);
  return path.join(dir, filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 2 Purchase Invoices & Supplier Settlement', () => {
  it('P2-T02: separates vat_input_receivable on recordPurchase, rejects duplicate invoice per supplier, and settles supplier payable', () => {
    const db = openDatabase({ dbPath: createTempDbPath('p2-t02.db') });
    try {
      applySchemaAndSeeds(db);

      const sup = inventorySupplierCreateAction.execute(
        {
          id: 'sup_roast_1',
          name: 'Cairo Coffee Roasters',
          phone: '01000001234',
          tax_id: 'TAX-991122',
        },
        { db, actorType: 'system' },
      );

      const beans = inventoryItemCreateAction.execute(
        {
          id: 'itm_beans_p2',
          sku: 'BEANS-01',
          name: 'Arabica Beans 1kg',
          item_type: 'raw_ingredient',
          base_unit: 'gram',
          purchase_unit_name: 'kg',
          conversion_to_base: 1000,
        },
        { db, actorType: 'system' },
      );

      const purchase = inventoryRecordPurchaseAction.execute(
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_br1_main',
          supplier_id: sup.data.id,
          invoice_number: 'INV-2026-001',
          invoice_date: '2026-11-18',
          created_by: 'user_owner_default',
          lines: [
            {
              item_id: beans.data.id,
              purchase_qty: 10,
              line_net_piasters: 50_000,
              line_vat_piasters: 7_000,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      expect(purchase.data.subtotal_piasters).toBe(50_000);
      expect(purchase.data.vat_input_receivable_piasters).toBe(7_000);
      expect(purchase.data.total_piasters).toBe(57_000);
      expect(purchase.data.status).toBe('posted');

      const itemProjection = db
        .prepare('SELECT avg_cost_milli_piasters FROM items WHERE id = ?')
        .get(beans.data.id) as { avg_cost_milli_piasters: number };
      expect(itemProjection.avg_cost_milli_piasters).toBe(5000);

      // Duplicate invoice number for same supplier MUST fail
      expect(() => {
        inventoryRecordPurchaseAction.execute(
          {
            branch_id: 'branch_br1',
            warehouse_id: 'wh_br1_main',
            supplier_id: sup.data.id,
            invoice_number: 'INV-2026-001',
            invoice_date: '2026-11-18',
            created_by: 'user_owner_default',
            lines: [
              {
                item_id: beans.data.id,
                purchase_qty: 2,
                line_net_piasters: 10_000,
                line_vat_piasters: 1_400,
              },
            ],
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        );
      }).toThrow(/duplicate_invoice/);

      // Partial settlement -> partially_paid
      const partialSettle = inventoryPurchaseSettleAction.execute(
        {
          purchase_invoice_id: purchase.data.purchase_invoice_id,
          amount_piasters: 30_000,
          paid_from_account_role: 'main_safe',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(partialSettle.data.status).toBe('partially_paid');
      expect(partialSettle.data.remaining_payable_piasters).toBe(27_000);

      // Final settlement -> paid with 0 payable remaining
      const fullSettle = inventoryPurchaseSettleAction.execute(
        {
          purchase_invoice_id: purchase.data.purchase_invoice_id,
          amount_piasters: 27_000,
          paid_from_account_role: 'instapay',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(fullSettle.data.status).toBe('paid');
      expect(fullSettle.data.paid_amount_piasters).toBe(57_000);
      expect(fullSettle.data.remaining_payable_piasters).toBe(0);

      const invRow = db
        .prepare('SELECT paid_amount_piasters, total_piasters, status FROM purchase_invoices WHERE id = ?')
        .get(purchase.data.purchase_invoice_id) as {
        paid_amount_piasters: number;
        total_piasters: number;
        status: string;
      };
      expect(invRow.paid_amount_piasters).toBe(invRow.total_piasters);
      expect(invRow.status).toBe('paid');
    } finally {
      db.close();
    }
  });
});
