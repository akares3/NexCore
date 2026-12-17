import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { hashPinOrPassword } from '@nexcore/core';
import {
  NexCorePluginHarness,
} from '../src/index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 9 / P9-T01: Decoupled NexCash & Catalog Availability', () => {
  it('allows disabling NexCash without affecting NexCRM, and registers upcoming catalog plugins as coming_soon', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-t01-'));
    tempDirs.push(dir);
    const db = openDatabase({ dbPath: path.join(dir, 'p9-t01.sqlite') });

    try {
      applySchemaAndSeeds(db);
      const mgrHash = hashPinOrPassword('9988');
      db.prepare(
        `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
         VALUES ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z')`,
      ).run(mgrHash);

      db.prepare(
        `INSERT INTO devices (id, branch_id, code, name, device_type, device_token_hash, last_sequence_number, is_active, created_at)
         VALUES ('dev_1', 'branch_br1', 'DEV-BR1-1', 'Main Terminal', 'pos', 'tok_dev1', 0, 1, '2026-01-01T00:00:00Z')`,
      ).run();

      const harness = new NexCorePluginHarness();
      const branchId = 'branch_br1';

      // 1. Verify built-in NexCustody & upcoming vertical catalog entries exist
      const custodyManifest = harness.getManifest('nexcore.plugin.nexcustody');
      const contractingManifest = harness.getManifest('nexcore.plugin.nexcontracting');
      const furnitureManifest = harness.getManifest('nexcore.plugin.nexfurniture');

      expect(custodyManifest).toBeDefined();
      expect(custodyManifest?.availability).toBe('builtin');
      expect(custodyManifest?.vertical).toBe('custody');
      expect(custodyManifest?.icon).toBe('wallet');

      expect(contractingManifest).toBeDefined();
      expect(contractingManifest?.availability).toBe('coming_soon');
      expect(contractingManifest?.vertical).toBe('contracting');

      expect(furnitureManifest).toBeDefined();
      expect(furnitureManifest?.availability).toBe('coming_soon');
      expect(furnitureManifest?.vertical).toBe('manufacturing');

      // 2. Attempting to enable a coming_soon plugin MUST throw PLUGIN_NOT_AVAILABLE
      expect(() => {
        harness.setPluginEnabled(db, branchId, 'nexcore.plugin.nexcontracting', true, {
          actorId: 'user_manager_1',
          deviceId: 'dev_1',
        });
      }).toThrow(/PLUGIN_NOT_AVAILABLE.*coming soon/);

      // 3. Verify built-in plugins have availability 'builtin' and icon
      const cashManifest = harness.getManifest('nexcore.plugin.nexcash');
      const crmManifest = harness.getManifest('nexcore.plugin.nexcrm');
      const stockManifest = harness.getManifest('nexcore.plugin.nexstock');
      const booksManifest = harness.getManifest('nexcore.plugin.nexbooks');

      expect(cashManifest?.availability).toBe('builtin');
      expect(crmManifest?.availability).toBe('builtin');
      expect(stockManifest?.availability).toBe('builtin');
      expect(booksManifest?.availability).toBe('builtin');

      // 4. Verify NexCRM requires is empty (decoupled from NexCash)
      expect(crmManifest?.requires).toEqual([]);

      // 5. Initial state: Both NexCash and NexCRM are enabled
      expect(harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexcash')).toBe(true);
      expect(harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexcrm')).toBe(true);

      // Disable NexKitchen first if enabled (because NexKitchen requires NexCash)
      if (harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexkitchen')) {
        harness.setPluginEnabled(db, branchId, 'nexcore.plugin.nexkitchen', false, {
          actorId: 'user_manager_1',
          deviceId: 'dev_1',
        });
      }

      // 6. NOW disable NexCash: MUST SUCCEED without throwing PLUGIN_HAS_ACTIVE_DEPENDENTS
      const disabledStatus = harness.setPluginEnabled(
        db,
        branchId,
        'nexcore.plugin.nexcash',
        false,
        {
          actorId: 'user_manager_1',
          deviceId: 'dev_1',
        },
      );
      expect(disabledStatus.is_enabled).toBe(false);

      // 7. NexCash is disabled, while NexCRM and NexBooks remain enabled
      expect(harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexcash')).toBe(false);
      expect(harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexcrm')).toBe(true);
      expect(harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexbooks')).toBe(true);
      expect(harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexstock')).toBe(true);

      // 8. Active UI slots should not contain NexCash routes (/pos, /shifts) but contain NexCRM (/customers)
      const activeSlots = harness.getActiveUiSlots(db, branchId);
      const routes = activeSlots.map((s) => s.route).filter(Boolean);
      expect(routes).not.toContain('/pos');
      expect(routes).not.toContain('/shifts');
      expect(routes).toContain('/customers');
      expect(routes).toContain('/stock');
      expect(routes).toContain('/accounting');
    } finally {
      db.close();
    }
  });
});
