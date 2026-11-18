import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  inventoryItemCreateAction,
  inventoryRecordPurchaseAction,
  inventoryStockOpeningAction,
  inventoryStockReconcileAction,
  inventorySupplierCreateAction,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p2-t04-'));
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

describe('Phase 2 Stock Reconciliation, Valuations & Append-Only Triggers', () => {
  it('P2-T04: reconciles stock counts, rebuilds avg_cost_milli_piasters, snapshots stock_valuations, and blocks stock_movements UPDATE/DELETE with ABORT', () => {
    const db = openDatabase({ dbPath: createTempDbPath('p2-t04.db') });
    try {
      applySchemaAndSeeds(db);

      const sup = inventorySupplierCreateAction.execute(
        { id: 'sup_p2_t04', name: 'Dairy Co' },
        { db, actorType: 'system' },
      );

      const milk = inventoryItemCreateAction.execute(
        {
          id: 'itm_milk_p2_t04',
          sku: 'MILK-T04',
          name: 'Fresh Milk',
          item_type: 'raw_ingredient',
          base_unit: 'ml',
          purchase_unit_name: 'liter',
          conversion_to_base: 1000,
        },
        { db, actorType: 'system' },
      );

      // Batch 1: 1000 ml @ 4000 milli-piasters/ml
      inventoryStockOpeningAction.execute(
        {
          warehouse_id: 'wh_br1_main',
          item_id: milk.data.id,
          qty_base_units: 1000,
          unit_cost_milli_piasters: 4000,
        },
        { db, actorType: 'system' },
      );

      // Batch 2: 1000 ml @ 6000 milli-piasters/ml -> weighted avg = 5000 milli-piasters/ml
      inventoryRecordPurchaseAction.execute(
        {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_br1_main',
          supplier_id: sup.data.id,
          invoice_number: 'INV-T04-1',
          invoice_date: '2026-11-18',
          created_by: 'user_owner_default',
          lines: [
            {
              item_id: milk.data.id,
              purchase_qty: 1,
              line_net_piasters: 6000,
              line_vat_piasters: 0,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Simulate stale projection on items row before reconcile
      db.prepare('UPDATE items SET avg_cost_milli_piasters = 999 WHERE id = ?').run(milk.data.id);

      const reconcileRes = inventoryStockReconcileAction.execute(
        {
          warehouse_id: 'wh_br1_main',
          approved_by_user_id: 'user_owner_default',
          as_of_date: '2026-11-18',
          counted_lines: [
            {
              item_id: milk.data.id,
              counted_qty_base_units: 1850,
            },
          ],
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      const lineSummary = reconcileRes.data.items[0];
      expect(lineSummary?.system_qty_base_units).toBe(2000);
      expect(lineSummary?.variance_qty_base_units).toBe(-150);
      expect(lineSummary?.rebuilt_avg_cost_milli_piasters).toBe(5000);

      const itemAfter = db
        .prepare('SELECT avg_cost_milli_piasters FROM items WHERE id = ?')
        .get(milk.data.id) as { avg_cost_milli_piasters: number };
      expect(itemAfter.avg_cost_milli_piasters).toBe(5000);

      const valuationRow = db
        .prepare(
          `SELECT qty_base_units, avg_cost_milli_piasters, total_valuation_piasters, reason
           FROM stock_valuations
           WHERE id = ?`,
        )
        .get(lineSummary?.valuation_id ?? '') as {
        qty_base_units: number;
        avg_cost_milli_piasters: number;
        total_valuation_piasters: number;
        reason: string;
      };
      expect(valuationRow.qty_base_units).toBe(1850);
      expect(valuationRow.avg_cost_milli_piasters).toBe(5000);
      expect(valuationRow.total_valuation_piasters).toBe(9250);
      expect(valuationRow.reason).toBe('reconciliation');

      // Append-only triggers on stock_movements MUST block UPDATE and DELETE with ABORT
      expect(() => {
        db.prepare('UPDATE stock_movements SET quantity_delta_base_units = 999').run();
      }).toThrow(/stock_movements is append-only/);

      expect(() => {
        db.prepare('DELETE FROM stock_movements').run();
      }).toThrow(/stock_movements is append-only/);
    } finally {
      db.close();
    }
  });
});
