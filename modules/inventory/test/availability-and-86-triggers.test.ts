import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { coreUserCreateAction } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  inventoryGetBalancesAction,
  inventoryItemCreateAction,
  inventorySetAvailabilityAction,
  inventoryStockOpeningAction,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p2-t03-'));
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

describe('Phase 2 Item Availability & 86 Manager Triggers', () => {
  it('P2-T03: enforces manager approval trigger on manual_86, updates available_to_sell, and logs transitions in item_availability_log', () => {
    const db = openDatabase({ dbPath: createTempDbPath('p2-t03.db') });
    try {
      applySchemaAndSeeds(db);

      coreUserCreateAction.execute(
        {
          id: 'usr_cashier_p2',
          organization_id: 'org_default',
          branch_id: 'branch_br1',
          name: 'Cashier P2',
          role_id: 'role_cashier',
          pin_code: '1122',
        },
        { db, actorType: 'system' },
      );

      coreUserCreateAction.execute(
        {
          id: 'usr_manager_p2',
          organization_id: 'org_default',
          branch_id: 'branch_br1',
          name: 'Manager P2',
          role_id: 'role_manager',
          pin_code: '7788',
        },
        { db, actorType: 'system' },
      );

      const cake = inventoryItemCreateAction.execute(
        {
          id: 'itm_cake_p2',
          sku: 'CAKE-01',
          name: 'Cheesecake Slice',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          sale_price_piasters: 9500,
        },
        { db, actorType: 'system' },
      );

      inventoryStockOpeningAction.execute(
        {
          warehouse_id: 'wh_br1_main',
          item_id: cake.data.id,
          qty_base_units: 24,
          unit_cost_milli_piasters: 45_000,
        },
        { db, actorType: 'system' },
      );

      const initialBalances = inventoryGetBalancesAction.execute(
        { warehouse_id: 'wh_br1_main' },
        { db, actorType: 'system' },
      );
      const cakeBal1 = initialBalances.data.items.find((i) => i.itemId === cake.data.id);
      expect(cakeBal1?.availableToSell).toBe(24);
      expect(cakeBal1?.isAvailable).toBe(true);

      // manual_86 without approved_by_user_id MUST fail
      expect(() => {
        inventorySetAvailabilityAction.execute(
          {
            item_id: cake.data.id,
            branch_id: 'branch_br1',
            is_available: 0,
            reason: 'manual_86',
          },
          { db, actorType: 'system' },
        );
      }).toThrow();

      // manual_86 approved by cashier MUST fail via SQLite trigger
      expect(() => {
        inventorySetAvailabilityAction.execute(
          {
            item_id: cake.data.id,
            branch_id: 'branch_br1',
            is_available: 0,
            reason: 'manual_86',
            approved_by_user_id: 'usr_cashier_p2',
          },
          { db, actorType: 'system' },
        );
      }).toThrow(/manual_86 requires manager or owner approval/);

      // manual_86 approved by manager SUCCEEDS
      const set86 = inventorySetAvailabilityAction.execute(
        {
          item_id: cake.data.id,
          branch_id: 'branch_br1',
          is_available: 0,
          reason: 'manual_86',
          approved_by_user_id: 'usr_manager_p2',
        },
        { db, actorType: 'user', actorId: 'usr_manager_p2', deviceId: 'device_srv_br1' },
      );
      expect(set86.data.is_available).toBe(0);

      const after86Balances = inventoryGetBalancesAction.execute(
        { warehouse_id: 'wh_br1_main' },
        { db, actorType: 'system' },
      );
      const cakeBal2 = after86Balances.data.items.find((i) => i.itemId === cake.data.id);
      expect(cakeBal2?.isAvailable).toBe(false);
      expect(cakeBal2?.availableToSell).toBe(0);

      // Restore availability -> logs previous_reason='manual_86'
      const restored = inventorySetAvailabilityAction.execute(
        {
          item_id: cake.data.id,
          branch_id: 'branch_br1',
          is_available: 1,
          reason: 'restored',
          approved_by_user_id: 'usr_manager_p2',
        },
        { db, actorType: 'user', actorId: 'usr_manager_p2', deviceId: 'device_srv_br1' },
      );
      expect(restored.data.previous_reason).toBe('manual_86');

      const logRows = db
        .prepare(
          `SELECT reason, previous_reason, approved_by_user_id
           FROM item_availability_log
           WHERE item_id = ? AND branch_id = ?
           ORDER BY rowid ASC`,
        )
        .all(cake.data.id, 'branch_br1') as Array<{
        reason: string;
        previous_reason: string | null;
        approved_by_user_id: string | null;
      }>;
      expect(logRows).toHaveLength(2);
      expect(logRows[0]?.reason).toBe('manual_86');
      expect(logRows[0]?.previous_reason).toBeNull();
      expect(logRows[1]?.reason).toBe('restored');
      expect(logRows[1]?.previous_reason).toBe('manual_86');

      // Direct UPDATE trigger test: trying to flip existing 'restored' row to 'manual_86' with cashier must ABORT
      expect(() => {
        inventorySetAvailabilityAction.execute(
          {
            item_id: cake.data.id,
            branch_id: 'branch_br1',
            is_available: 0,
            reason: 'manual_86',
            approved_by_user_id: 'usr_cashier_p2',
          },
          { db, actorType: 'system' },
        );
      }).toThrow(/manual_86 requires manager or owner approval/);
    } finally {
      db.close();
    }
  });
});
