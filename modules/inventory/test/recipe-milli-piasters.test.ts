import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  calculateRecipeCostAndRequirements,
  deductOrderRecipeStock,
  inventoryItemCreateAction,
  inventoryRecipeSetAction,
  inventoryStockOpeningAction,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p2-t01-'));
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

describe('Phase 2 Recipe Milli-Piaster Costing & Uniqueness', () => {
  it('P2-T01: enforces UNIQUE(parent_item_id, variant_key) and keeps 300-order recipe cost drift <= 1000 milli-piasters', () => {
    const db = openDatabase({ dbPath: createTempDbPath('p2-t01.db') });
    try {
      applySchemaAndSeeds(db);

      const coffee = inventoryItemCreateAction.execute(
        {
          id: 'itm_beans',
          sku: 'RAW-BEANS',
          name: 'Espresso Beans',
          item_type: 'raw_ingredient',
          base_unit: 'gram',
          purchase_unit_name: 'kg',
          conversion_to_base: 1000,
        },
        { db, actorType: 'system' },
      );

      const milk = inventoryItemCreateAction.execute(
        {
          id: 'itm_milk',
          sku: 'RAW-MILK',
          name: 'Whole Milk',
          item_type: 'raw_ingredient',
          base_unit: 'ml',
          purchase_unit_name: 'liter',
          conversion_to_base: 1000,
        },
        { db, actorType: 'system' },
      );

      const latte = inventoryItemCreateAction.execute(
        {
          id: 'itm_latte',
          sku: 'MENU-LATTE',
          name: 'Cafe Latte',
          item_type: 'recipe_item',
          base_unit: 'piece',
          purchase_unit_name: 'cup',
          conversion_to_base: 1,
          sale_price_piasters: 7500,
        },
        { db, actorType: 'system' },
      );

      // Opening balances with non-round milli-piaster costs
      inventoryStockOpeningAction.execute(
        {
          warehouse_id: 'wh_br1_main',
          item_id: coffee.data.id,
          qty_base_units: 100_000,
          unit_cost_milli_piasters: 333,
        },
        { db, actorType: 'system' },
      );

      inventoryStockOpeningAction.execute(
        {
          warehouse_id: 'wh_br1_main',
          item_id: milk.data.id,
          qty_base_units: 200_000,
          unit_cost_milli_piasters: 717,
        },
        { db, actorType: 'system' },
      );

      inventoryRecipeSetAction.execute(
        {
          parent_item_id: latte.data.id,
          variant_key: 'BASE',
          lines: [
            {
              ingredient_item_id: coffee.data.id,
              quantity_base_units: 18,
              yield_factor_bps: 9500,
            },
            {
              ingredient_item_id: milk.data.id,
              quantity_base_units: 200,
              yield_factor_bps: 8700,
            },
          ],
        },
        { db, actorType: 'system' },
      );

      // Duplicate (parent_item_id, variant_key) MUST fail UNIQUE constraint
      expect(() => {
        inventoryRecipeSetAction.execute(
          {
            parent_item_id: latte.data.id,
            variant_key: 'BASE',
            lines: [
              {
                ingredient_item_id: coffee.data.id,
                quantity_base_units: 20,
                yield_factor_bps: 10000,
              },
            ],
          },
          { db, actorType: 'system' },
        );
      }).toThrow(/UNIQUE constraint failed/);

      const singleCalc = calculateRecipeCostAndRequirements(db, latte.data.id, 1, 'BASE');
      const theoretical300Milli = singleCalc.totalExactCostMilliPiasters * 300;

      for (let orderNum = 1; orderNum <= 300; orderNum += 1) {
        deductOrderRecipeStock(db, {
          warehouseId: 'wh_br1_main',
          branchId: 'branch_br1',
          parentItemId: latte.data.id,
          variantKey: 'BASE',
          orderQty: 1,
          referenceType: 'test_order',
          referenceId: `ord_${orderNum}`,
          actorType: 'system',
          idempotencyKeyPrefix: `p2t01_${orderNum}`,
        });
      }

      const bookedRow = db
        .prepare(
          `SELECT COALESCE(SUM(cost_piasters_total), 0) AS total_piasters
           FROM stock_movements
           WHERE movement_type = 'sale_deduction' AND reference_type = 'test_order'`,
        )
        .get() as { total_piasters: number };

      const bookedMilli = bookedRow.total_piasters * 1000;
      const absDriftMilli = Math.abs(bookedMilli - theoretical300Milli);
      expect(absDriftMilli).toBeLessThanOrEqual(1000);
    } finally {
      db.close();
    }
  });
});
